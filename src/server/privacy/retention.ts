import { appendAudit } from "../audit.ts";
import { getDb } from "../db/client.ts";
import { withTransaction } from "../db/transaction.ts";
import { getDeps } from "../deps.ts";
import { log } from "../log.ts";
import { PRESCRIPTIONS_COLLECTION, type RxDoc } from "../prescriptions/prescriptions.ts";
import { RX_RETENTION_MS } from "./inventory.ts";
import { rxReferencedByOrder, unreferencedRxCandidates } from "./kept.ts";

/**
 * The prescription retention run (H10), `GET /api/cron/retention`. A prescription that was
 * reviewed (not `pending`) and is older than `RX_RETENTION_MS` is deleted with its file, unless
 * an order references it: that is the dispensing record, kept by `rxReferencedByOrder`, the same
 * rule the erase uses (provisional until owner gate G9). A `pending` prescription is never touched.
 * Deleting a medical record cannot be undone, so the run fails closed: the reference is checked
 * again inside the delete's own transaction (an order placed after the read still wins), the
 * delete is conditional on the status as read, and any database error ends the run before any
 * further deletion.
 */

export const RETENTION_BATCH = 200;
/** After this long (by `performance.now()`) the run starts no new prescription. The route allows 60 s. */
export const RETENTION_BUDGET_MS = 50_000;

export type RetentionResult = {
  examined: number;
  deleted: number;
  kept: number;
  files: number;
  stopped: "done" | "budget";
};

export async function runRetention(
  now: Date,
  opts: { budgetMs?: number; batch?: number } = {},
): Promise<RetentionResult> {
  const { budgetMs = RETENTION_BUDGET_MS, batch = RETENTION_BATCH } = opts;
  const start = performance.now();
  const rows = await unreferencedRxCandidates(
    new Date(now.getTime() - RX_RETENTION_MS),
    batch,
    now,
  );
  const res: RetentionResult = { examined: 0, deleted: 0, kept: 0, files: 0, stopped: "done" };

  try {
    for (const rx of rows) {
      if (performance.now() - start >= budgetMs) {
        res.stopped = "budget";
        break;
      }
      res.examined++;
      const gone = await withTransaction(async (session) => {
        if (await rxReferencedByOrder(rx._id, session)) return false;
        const del = await (
          await getDb()
        )
          .collection<RxDoc>(PRESCRIPTIONS_COLLECTION)
          .deleteOne({ _id: rx._id, status: rx.status }, { session });
        return del.deletedCount === 1;
      });
      if (!gone) {
        res.kept++;
        continue;
      }
      res.deleted++;
      res.files += await deleteFile(rx.file.key);
    }
  } catch (e) {
    // What was already deleted is gone for good: record it, then end the run with the error.
    await audit(res, now).catch((auditErr: unknown) => {
      log.error("retention audit failed", auditErr);
    });
    throw e;
  }
  await audit(res, now);
  return res;
}

/** After the commit, never inside it. Best effort: N8's sweep removes an orphan later. 1 or 0. */
async function deleteFile(key: string): Promise<number> {
  try {
    await getDeps().files.delete(key);
    return 1;
  } catch (e) {
    log.warn("retention file delete failed", { err: e instanceof Error ? e.name : "unknown" });
    return 0;
  }
}

/** One `retention.run` row (counts only) when the run deleted anything; nothing otherwise. */
async function audit(res: RetentionResult, at: Date): Promise<void> {
  if (res.deleted === 0) return;
  await appendAudit({
    at,
    action: "retention.run",
    actor: { type: "system" },
    meta: { examined: res.examined, deleted: res.deleted, kept: res.kept, files: res.files },
  });
}
