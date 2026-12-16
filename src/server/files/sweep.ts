import { MongoServerError, ObjectId } from "mongodb";
import { getDb } from "../db/client.ts";
import { registerIndexes } from "../db/indexes.ts";
import { getDeps } from "../deps.ts";
import { PRESCRIPTIONS_COLLECTION, RX_STAGING_COLLECTION } from "../prescriptions/prescriptions.ts";
import type { FileStore } from "../providers/types.ts";
import { log } from "../log.ts";

/**
 * The prescription file sweep (N8), run hourly by `GET /api/cron/sweep`. It deletes stored files
 * that no live record can reach: staging uploads whose slot is gone, and final files whose
 * prescription record does not exist (a finalise whose commit failed or was unknown keeps its
 * file, R6). Deleting a medical file cannot be undone, so the sweep fails closed: a file younger
 * than `SWEEP_AGE_MS`, a key that does not parse, a key whose record or slot exists, and any key
 * whose lookup failed are kept. Any error stops the run before more deletes and is rethrown; only
 * its name is logged, never a key, cursor (a cursor is a key) or message.
 *
 * Blob lists by name, not age, so each prefix's place in the listing is saved in `sweep_state`
 * after every page: young files at the front cannot starve older ones further on. A page is only
 * passed once every file it condemned is deleted; when the delete or time budget runs out first,
 * the cursor stays and the next run lists that page again (deletes are idempotent). Runs may
 * overlap: both delete the same orphans and the later cursor write wins.
 */

/** A file this young is never deleted: a slot lives 15 minutes and a finalise well under one. */
export const SWEEP_AGE_MS = 3_600_000;
/** Per run: at most `pages` list pages of `pageSize` keys per prefix, and `deletes` deletions. */
export const SWEEP_LIMITS = { pages: 5, pageSize: 500, deletes: 200 } as const;
export type SweepLimits = { pages: number; pageSize: number; deletes: number };
/** After this long (by `getDeps().now()`) a run starts no new page or delete batch. The route allows 60 s. */
export const SWEEP_RUN_BUDGET_MS = 50_000;
/** Deletions run this many at a time. */
const DELETE_BATCH = 10;

export const SWEEP_STATE_COLLECTION = "sweep_state";
/** One document per prefix; `cursor` null means the next run starts at the front. */
export type SweepStateDoc = { _id: SweepPrefix; cursor: string | null; updatedAt: Date };
type SweepPrefix = "rx/" | "rx-staging/";
registerIndexes(SWEEP_STATE_COLLECTION, []); // no indexes: two documents, read by _id

/** `rx/<userIdHex>/<recordIdHex>.<webp|pdf>`, the only final key the upload service writes. */
export const FINAL_KEY = /^rx\/([0-9a-f]{24})\/([0-9a-f]{24})\.(webp|pdf)$/;
/** `rx-staging/<userIdHex>/<slotId>`, the slot id being 22 base64url characters. */
export const STAGING_KEY = /^rx-staging\/([0-9a-f]{24})\/([A-Za-z0-9_-]{22})$/;

export type SweepCounts = { scanned: number; deleted: number; kept: number; malformed: number };
export type SweepResult = {
  staging: SweepCounts;
  final: SweepCounts;
  /** The prefix's listing reached its end in this run (its cursor is back to null). */
  done: { staging: boolean; final: boolean };
};

type Run = {
  files: FileStore;
  limits: SweepLimits;
  cutoff: number;
  deadline: number;
  deletesLeft: number;
  now: Date;
};

const overBudget = (run: Run) => getDeps().now().getTime() >= run.deadline;

async function stateCollection() {
  return (await getDb()).collection<SweepStateDoc>(SWEEP_STATE_COLLECTION);
}

async function saveCursor(prefix: SweepPrefix, cursor: string | null, at: Date): Promise<void> {
  const write = async () =>
    (await stateCollection()).updateOne(
      { _id: prefix },
      { $set: { cursor, updatedAt: at } },
      { upsert: true },
    );
  try {
    await write();
  } catch (e) {
    // Two runs inserting the first state document at once: the loser's upsert now updates.
    if (!(e instanceof MongoServerError && e.code === 11000)) throw e;
    await write();
  }
}

/** The ids of `ids` that exist in `collection`, read from the primary so a fresh commit counts. */
async function existingIds<T extends string | ObjectId>(
  collection: string,
  ids: T[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const found = await (
    await getDb()
  )
    .collection<{ _id: T }>(collection)
    .find({ _id: { $in: ids } } as never, { projection: { _id: 1 }, readPreference: "primary" })
    .toArray();
  return new Set(found.map((d) => String(d._id)));
}

/**
 * Of the old keys on one page, those that may be deleted. A key that does not parse is
 * `malformed`; a parsed key whose slot (staging) or record (final) exists is `kept`. Throws if
 * the lookup fails, before anything is deleted.
 */
async function condemn(
  prefix: SweepPrefix,
  keys: string[],
  counts: SweepCounts,
): Promise<string[]> {
  const pattern = prefix === "rx/" ? FINAL_KEY : STAGING_KEY;
  const parsed: { key: string; id: string }[] = [];
  for (const key of keys) {
    const m = pattern.exec(key);
    if (m) parsed.push({ key, id: m[2]! });
    else counts.malformed++;
  }
  const live =
    prefix === "rx/"
      ? await existingIds(
          PRESCRIPTIONS_COLLECTION,
          parsed.map((p) => new ObjectId(p.id)),
        )
      : await existingIds(
          RX_STAGING_COLLECTION,
          parsed.map((p) => p.id),
        );
  const doomed = parsed.filter((p) => !live.has(p.id)).map((p) => p.key);
  counts.kept += parsed.length - doomed.length;
  return doomed;
}

/**
 * Deletes `keys` in batches; false when the time budget ran out before all were deleted. Every
 * delete of a batch is settled before counting, so `deleted` counts exactly the confirmed ones;
 * then the first failure, if any, is rethrown.
 */
async function deleteAll(run: Run, keys: string[], counts: SweepCounts): Promise<boolean> {
  for (let i = 0; i < keys.length; i += DELETE_BATCH) {
    if (overBudget(run)) return false;
    const batch = keys.slice(i, i + DELETE_BATCH);
    const settled = await Promise.allSettled(batch.map((k) => run.files.delete(k)));
    const done = settled.filter((r) => r.status === "fulfilled").length;
    counts.deleted += done;
    run.deletesLeft -= done;
    const failed = settled.find((r) => r.status === "rejected");
    if (failed) throw failed.reason;
  }
  return true;
}

/** Sweeps one prefix from its saved cursor; true when its listing reached the end. */
async function sweepPrefix(run: Run, prefix: SweepPrefix, counts: SweepCounts): Promise<boolean> {
  let cursor = (await (await stateCollection()).findOne({ _id: prefix }))?.cursor ?? null;
  for (let p = 0; p < run.limits.pages; p++) {
    if (overBudget(run)) return false;
    let page;
    try {
      page = await run.files.list(prefix, { cursor, limit: run.limits.pageSize });
    } catch (e) {
      // A saved cursor the store now refuses (expired, another store) would fail every run at
      // the same place: start this prefix over next run. Only costs work; nothing is skipped.
      if (cursor !== null) await saveCursor(prefix, null, run.now).catch(() => {});
      throw e;
    }
    counts.scanned += page.items.length;
    // An invalid date compares false, so its file counts as young and is kept.
    const old = page.items.filter((i) => i.uploadedAt.getTime() <= run.cutoff).map((i) => i.key);
    const doomed = await condemn(prefix, old, counts);
    const allowed = doomed.slice(0, run.deletesLeft);
    if (!(await deleteAll(run, allowed, counts))) return false;
    if (allowed.length < doomed.length) return false; // budget spent mid-page: list it again next run
    cursor = page.cursor;
    await saveCursor(prefix, cursor, run.now);
    if (cursor === null) return true;
  }
  return false;
}

/** The counts of a run that failed, by the error it threw (files may already be deleted). */
const partials = new WeakMap<object, SweepResult>();

/**
 * The partial counts of the run that threw `e`, or undefined for any other error. A failed run
 * may have deleted files before the error, and those deletions must still be audited.
 */
export function partialSweep(e: unknown): SweepResult | undefined {
  return typeof e === "object" && e !== null ? partials.get(e) : undefined;
}

/**
 * One sweep at `now`: staging first, then final, sharing one delete budget. Counts only. Any
 * error is logged by name and rethrown unchanged, with the run's counts so far readable through
 * `partialSweep(error)`; the next run resumes from the saved cursors.
 */
export async function sweepRxFiles(
  now: Date,
  limits: SweepLimits = SWEEP_LIMITS,
): Promise<SweepResult> {
  const run: Run = {
    files: getDeps().files,
    limits,
    cutoff: now.getTime() - SWEEP_AGE_MS,
    deadline: getDeps().now().getTime() + SWEEP_RUN_BUDGET_MS,
    deletesLeft: limits.deletes,
    now,
  };
  const zero = (): SweepCounts => ({ scanned: 0, deleted: 0, kept: 0, malformed: 0 });
  const result: SweepResult = {
    staging: zero(),
    final: zero(),
    done: { staging: false, final: false },
  };
  // Each prefix has its own try, so a persistent error in `rx-staging/` does not leave erased
  // prescription files in `rx/` unswept (the P1 ruling leaves them to this sweep). Each stays
  // fail-closed; the first error is rethrown after both ran, with the partial counts.
  let failure: { error: unknown } | null = null;
  for (const prefix of ["rx-staging/", "rx/"] as const) {
    const staging = prefix === "rx-staging/";
    try {
      const finished = await sweepPrefix(run, prefix, staging ? result.staging : result.final);
      if (staging) result.done.staging = finished;
      else result.done.final = finished;
    } catch (e) {
      // The prefix without its slash: `rx/` fails the logged code shape.
      log.error("rx sweep failed", e, { prefix: prefix.slice(0, -1) });
      failure ??= { error: e };
    }
  }
  if (failure) {
    if (typeof failure.error === "object" && failure.error !== null) {
      partials.set(failure.error, result);
    }
    throw failure.error;
  }
  return result;
}
