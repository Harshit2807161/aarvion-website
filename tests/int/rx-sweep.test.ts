import { randomBytes } from "node:crypto";
import { Collection, ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, maxDuration } from "@/app/api/cron/sweep/route";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import {
  partialSweep,
  sweepRxFiles,
  SWEEP_AGE_MS,
  SWEEP_LIMITS,
  SWEEP_RUN_BUDGET_MS,
  SWEEP_STATE_COLLECTION,
} from "@/server/files/sweep";
import {
  PRESCRIPTIONS_COLLECTION,
  RX_STAGING_COLLECTION,
} from "@/server/prescriptions/prescriptions";
import { createMemoryFiles } from "@/server/providers/memory-files";
import type { FileStore } from "@/server/providers/types";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";

/**
 * The prescription file sweep (Task N8): a memory store whose `uploadedAt` comes from the same
 * injected clock as `getDeps().now()`. Deleting a medical file cannot be undone, so most cases
 * here are about what must be kept.
 */
const START = Date.parse("2026-12-06T06:00:00Z");
const MIN = 60_000;
let t = START;
const now = () => new Date(t);
let files: FileStore;
let secret: string;

beforeAll(async () => {
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  delete process.env.CRON_SECRET;
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  vi.restoreAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  resetDepsForTests();
  t = START;
  files = createMemoryFiles({ now });
  setDepsForTests({ files, now });
  secret = randomBytes(32).toString("hex");
  process.env.CRON_SECRET = secret;
  await clearCollections(
    PRESCRIPTIONS_COLLECTION,
    RX_STAGING_COLLECTION,
    SWEEP_STATE_COLLECTION,
    "audit_logs",
  );
});

const hex = () => new ObjectId().toHexString();
const slotId = () => randomBytes(16).toString("base64url");
const stagingKey = (u = hex(), s = slotId()) => `rx-staging/${u}/${s}`;
const finalKey = (u = hex(), id = hex(), ext = "webp") => `rx/${u}/${id}.${ext}`;

/** Puts `key` as if uploaded `ageMs` before the sweep's `now` (START). */
async function putAged(key: string, ageMs: number): Promise<void> {
  t = START - ageMs;
  const type = key.startsWith("rx-staging/") ? "application/octet-stream" : "image/webp";
  await files.put(key, new Uint8Array([1]), type);
  t = START;
}
const exists = async (key: string) => (await files.get(key)) !== null;
async function allKeys(prefix: "rx/" | "rx-staging/"): Promise<string[]> {
  return (await files.list(prefix, { cursor: null, limit: 1000 })).items.map((i) => i.key);
}
async function insertRecord(id: string, userId: string): Promise<void> {
  await (
    await getDb()
  )
    .collection(PRESCRIPTIONS_COLLECTION)
    .insertOne({ _id: new ObjectId(id), userId: new ObjectId(userId), status: "pending" });
}
async function cursorOf(prefix: string): Promise<string | null | undefined> {
  const doc = await (
    await getDb()
  )
    .collection<{ _id: string; cursor: string | null }>(SWEEP_STATE_COLLECTION)
    .findOne({ _id: prefix });
  return doc?.cursor;
}

/** Makes every `find` on `collection` throw, as a Mongo outage would. */
function failFind(collection: string): void {
  const find = Collection.prototype.find;
  vi.spyOn(Collection.prototype, "find").mockImplementation(function (
    this: Collection,
    ...args: Parameters<Collection["find"]>
  ) {
    if (this.collectionName === collection) throw new Error("mongo down");
    return find.apply(this, args);
  } as Collection["find"]);
}

describe("sweepRxFiles: what is deleted", () => {
  it("pins the plan's values", () => {
    expect(SWEEP_AGE_MS).toBe(3_600_000);
    expect(SWEEP_LIMITS).toEqual({ pages: 5, pageSize: 500, deletes: 200 });
    expect(SWEEP_STATE_COLLECTION).toBe("sweep_state");
    expect(SWEEP_RUN_BUDGET_MS).toBeLessThan(maxDuration * 1000);
  });

  it("deletes a staging file 61 minutes old and keeps one 59 minutes old", async () => {
    const old = stagingKey();
    const young = stagingKey();
    await putAged(old, 61 * MIN);
    await putAged(young, 59 * MIN);
    const res = await sweepRxFiles(now());
    expect(await allKeys("rx-staging/")).toEqual([young]);
    expect(res.staging).toMatchObject({ scanned: 2, deleted: 1 });
    expect(res.done).toEqual({ staging: true, final: true });
  });

  it("keeps an old staging file whose slot still exists, and a staging key that does not parse", async () => {
    const u = hex();
    const s = slotId();
    const slotted = stagingKey(u, s);
    await (await getDb()).collection(RX_STAGING_COLLECTION).insertOne({
      _id: s as unknown as ObjectId,
      userId: new ObjectId(u),
      key: slotted,
      createdAt: new Date(START - 2 * 60 * MIN),
      expiresAt: new Date(START + 15 * MIN),
    });
    const odd = `rx-staging/${u}/not-a-slot`;
    await putAged(slotted, 2 * 60 * MIN);
    await putAged(odd, 2 * 60 * MIN);
    const res = await sweepRxFiles(now());
    expect(await allKeys("rx-staging/")).toEqual([odd, slotted].sort());
    expect(res.staging).toMatchObject({ deleted: 0, kept: 1, malformed: 1 });
  });

  it("deletes an old final file with no record, keeps one with a record (any owner), keeps a malformed key", async () => {
    const owner = hex();
    const orphan = finalKey(owner);
    const mineId = hex();
    const mine = finalKey(owner, mineId, "pdf");
    const otherId = hex();
    const others = finalKey(owner, otherId);
    const malformed = `rx/${owner}/notanid.webp`;
    for (const k of [orphan, mine, others, malformed]) await putAged(k, 2 * 60 * MIN);
    await insertRecord(mineId, owner);
    await insertRecord(otherId, hex()); // the record belongs to another user: still kept
    const res = await sweepRxFiles(now());
    expect(await exists(orphan)).toBe(false);
    expect(await allKeys("rx/")).toEqual([mine, others, malformed].sort());
    expect(res.final).toEqual({ scanned: 4, deleted: 1, kept: 2, malformed: 1 });
  });

  it("keeps a final file younger than an hour even with no record (a finalise in flight)", async () => {
    const young = finalKey();
    await putAged(young, 59 * MIN);
    const res = await sweepRxFiles(now());
    expect(await exists(young)).toBe(true);
    expect(res.final).toMatchObject({ scanned: 1, deleted: 0 });
  });

  it("keeps a final file whose record commits after the listing and before the lookup", async () => {
    const owner = hex();
    const id = hex();
    const key = finalKey(owner, id);
    await putAged(key, 2 * 60 * MIN); // a finalise slow enough to pass the age floor
    const list = files.list.bind(files);
    setDepsForTests({
      files: {
        ...files,
        list: async (prefix, opts) => {
          const page = await list(prefix, opts);
          if (prefix === "rx/") await insertRecord(id, owner); // the finalise commits now
          return page;
        },
      },
    });
    await sweepRxFiles(now());
    expect(await exists(key)).toBe(true);
  });
});

describe("sweepRxFiles: bounds and progress (Review Focus 5)", () => {
  it("makes progress past 1,200 young staging files through the saved cursor", async () => {
    const limits = { pages: 1, pageSize: 500, deletes: 200 };
    const young = "0".repeat(24);
    for (let i = 0; i < 1200; i++) await putAged(stagingKey(young), 5 * MIN);
    const old = ["a", "b", "c"].map((c) => stagingKey("f".repeat(24), c.repeat(22)));
    for (const k of old) await putAged(k, 2 * 60 * MIN);

    const first = await sweepRxFiles(now(), limits);
    expect(first.staging).toMatchObject({ scanned: 500, deleted: 0 });
    expect(first.done.staging).toBe(false);
    expect(await cursorOf("rx-staging/")).toEqual(expect.any(String));

    await sweepRxFiles(now(), limits);
    const third = await sweepRxFiles(now(), limits);
    expect(third.staging).toMatchObject({ deleted: 3 });
    expect(third.done.staging).toBe(true);
    for (const k of old) expect(await exists(k)).toBe(false);
    expect(await cursorOf("rx-staging/")).toBeNull();
    const left = await files.list("rx-staging/", { cursor: null, limit: 1000 });
    const rest = await files.list("rx-staging/", { cursor: left.cursor, limit: 1000 });
    expect(left.items.length + rest.items.length).toBe(1200); // every young file kept
  });

  it("deletes at most the run's budget, then the rest on the next run", async () => {
    for (let i = 0; i < 300; i++) await putAged(finalKey(), 2 * 60 * MIN);
    const limits = { pages: 5, pageSize: 500, deletes: 200 };
    const first = await sweepRxFiles(now(), limits);
    expect(first.final.deleted).toBe(200);
    expect(first.done.final).toBe(false);
    const second = await sweepRxFiles(now(), limits);
    expect(second.final.deleted).toBe(100);
    expect(second.done.final).toBe(true);
    expect(await allKeys("rx/")).toEqual([]);
  });

  it("shares one delete budget, staging first", async () => {
    for (let i = 0; i < 3; i++) await putAged(stagingKey(), 2 * 60 * MIN);
    for (let i = 0; i < 3; i++) await putAged(finalKey(), 2 * 60 * MIN);
    const res = await sweepRxFiles(now(), { pages: 5, pageSize: 500, deletes: 4 });
    expect(res.staging.deleted).toBe(3);
    expect(res.final.deleted).toBe(1);
    expect(res.done).toEqual({ staging: true, final: false });
  });

  it("starts no new page once the run's time budget is spent, and keeps the cursor", async () => {
    for (let i = 0; i < 3; i++) await putAged(stagingKey(), 5 * MIN);
    const list = files.list.bind(files);
    setDepsForTests({
      files: {
        ...files,
        list: async (prefix, opts) => {
          t += SWEEP_RUN_BUDGET_MS; // a slow listing uses the whole budget
          return list(prefix, opts);
        },
      },
    });
    const res = await sweepRxFiles(new Date(START), { pages: 5, pageSize: 1, deletes: 200 });
    expect(res.staging.scanned).toBe(1);
    expect(res.final.scanned).toBe(0);
    expect(res.done).toEqual({ staging: false, final: false });
    expect(await cursorOf("rx-staging/")).toEqual(expect.any(String));
  });
});

describe("sweepRxFiles: failures fail closed", () => {
  it("rejects and deletes no rx/ file when the prescriptions lookup fails", async () => {
    const orphans = [finalKey(), finalKey()];
    for (const k of orphans) await putAged(k, 2 * 60 * MIN);
    const find = Collection.prototype.find;
    vi.spyOn(Collection.prototype, "find").mockImplementation(function (
      this: Collection,
      ...args: Parameters<Collection["find"]>
    ) {
      if (this.collectionName === PRESCRIPTIONS_COLLECTION) throw new Error("mongo down");
      return find.apply(this, args);
    } as Collection["find"]);
    await expect(sweepRxFiles(now())).rejects.toThrow("mongo down");
    for (const k of orphans) expect(await exists(k)).toBe(true);
    expect(await cursorOf("rx/")).toBeUndefined();
  });

  it("deletes no staging file when the slot lookup fails", async () => {
    const old = stagingKey();
    await putAged(old, 2 * 60 * MIN);
    const find = Collection.prototype.find;
    vi.spyOn(Collection.prototype, "find").mockImplementation(function (
      this: Collection,
      ...args: Parameters<Collection["find"]>
    ) {
      if (this.collectionName === RX_STAGING_COLLECTION) throw new Error("mongo down");
      return find.apply(this, args);
    } as Collection["find"]);
    await expect(sweepRxFiles(now())).rejects.toThrow("mongo down");
    expect(await exists(old)).toBe(true);
  });

  it("a persistent rx-staging/ error does not stop the rx/ sweep, which still ends in the error", async () => {
    await putAged(stagingKey(), 2 * 60 * MIN);
    const doomed = finalKey();
    const kept = finalKey();
    await putAged(doomed, 2 * 60 * MIN);
    await putAged(kept, 2 * 60 * MIN);
    await insertRecord(kept.split("/")[2]!.split(".")[0]!, kept.split("/")[1]!);
    failFind(RX_STAGING_COLLECTION);
    const err = await sweepRxFiles(now()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("mongo down");
    expect(await exists(doomed)).toBe(false);
    expect(await exists(kept)).toBe(true);
    expect(partialSweep(err)).toMatchObject({
      staging: { deleted: 0 },
      final: { deleted: 1 },
      done: { staging: false, final: true },
    });
  });

  it("logs only the error name, never a key or the error's message", async () => {
    const key = finalKey();
    setDepsForTests({
      files: {
        ...files,
        list: async () => {
          throw new TypeError(`cannot list ${key}`);
        },
      },
    });
    await expect(sweepRxFiles(now())).rejects.toThrow(TypeError);
    const logged = vi.mocked(console.error).mock.calls.flat().map(String).join(" ");
    expect(logged).toContain("TypeError");
    expect(logged).not.toContain(key);
    expect(logged).not.toContain("cannot list");
  });

  it("two runs in parallel delete every orphan without an error", async () => {
    const orphans = Array.from({ length: 40 }, () => finalKey());
    const staged = Array.from({ length: 40 }, () => stagingKey());
    for (const k of [...orphans, ...staged]) await putAged(k, 2 * 60 * MIN);
    await Promise.all([sweepRxFiles(now()), sweepRxFiles(now())]);
    expect(await allKeys("rx/")).toEqual([]);
    expect(await allKeys("rx-staging/")).toEqual([]);
  });
});

describe("sweepRxFiles: a failure after deletions (fix round 1)", () => {
  it("reports the partial counts of a run that deleted staging files, then failed the rx/ lookup", async () => {
    const staged = [stagingKey(), stagingKey()];
    for (const k of staged) await putAged(k, 2 * 60 * MIN);
    await putAged(finalKey(), 2 * 60 * MIN);
    failFind(PRESCRIPTIONS_COLLECTION);
    const err = await sweepRxFiles(now()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(partialSweep(err)).toMatchObject({
      staging: { deleted: 2 },
      final: { deleted: 0 },
      done: { staging: true, final: false },
    });
    expect(partialSweep(new Error("other"))).toBeUndefined();
  });

  it("counts only confirmed deletes when one delete in a batch throws", async () => {
    const orphans = Array.from({ length: 5 }, () => finalKey());
    for (const k of orphans) await putAged(k, 2 * 60 * MIN);
    const bad = [...orphans].sort()[2]!;
    setDepsForTests({
      files: {
        ...files,
        delete: async (key) => {
          if (key === bad) throw new Error("blob down");
          return files.delete(key);
        },
      },
    });
    const err = await sweepRxFiles(now()).catch((e: unknown) => e);
    expect((err as Error).message).toBe("blob down");
    expect(await allKeys("rx/")).toEqual([bad]);
    expect(partialSweep(err)!.final.deleted).toBe(4);
    expect(await cursorOf("rx/")).toBeUndefined(); // the page is listed again next run
  });

  it("resets a saved cursor whose listing fails, so the next run starts over", async () => {
    await (
      await getDb()
    )
      .collection<{ _id: string; cursor: string | null; updatedAt: Date }>(SWEEP_STATE_COLLECTION)
      .insertOne({ _id: "rx-staging/", cursor: "rx-staging/stale-cursor", updatedAt: now() });
    const old = stagingKey();
    await putAged(old, 2 * 60 * MIN);
    const list = files.list.bind(files);
    setDepsForTests({
      files: {
        ...files,
        list: async (prefix, opts) => {
          if (opts.cursor !== null) throw new Error("bad cursor");
          return list(prefix, opts);
        },
      },
    });
    await expect(sweepRxFiles(now())).rejects.toThrow("bad cursor");
    expect(await cursorOf("rx-staging/")).toBeNull();
    const next = await sweepRxFiles(now());
    expect(next.staging.deleted).toBe(1);
    expect(await exists(old)).toBe(false);
  });
});

describe("GET /api/cron/sweep", () => {
  const call = (authorization?: string) =>
    GET(
      new Request("http://localhost:3000/api/cron/sweep", {
        headers: authorization === undefined ? {} : { authorization },
      }),
    );
  const auditRows = async () =>
    (await getDb()).collection("audit_logs").find({ action: "files.sweep" }).toArray();

  it("allows 60 seconds", () => {
    expect(maxDuration).toBe(60);
  });

  it("answers 401 without the Bearer secret and sweeps nothing", async () => {
    const old = stagingKey();
    await putAged(old, 2 * 60 * MIN);
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong")).status).toBe(401);
    expect(await exists(old)).toBe(true);
  });

  it("sweeps, answers the counts and writes one files.sweep audit row with counts only", async () => {
    await putAged(stagingKey(), 2 * 60 * MIN);
    await putAged(finalKey(), 2 * 60 * MIN);
    await putAged(`rx/${hex()}/notanid.webp`, 2 * 60 * MIN);
    const res = await call(`Bearer ${secret}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = await res.json();
    expect(body.staging).toMatchObject({ deleted: 1 });
    expect(body.final).toMatchObject({ deleted: 1, malformed: 1 });
    const rows = await auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "files.sweep",
      actor: { type: "system" },
      meta: { stagingDeleted: 1, finalDeleted: 1, malformed: 1, failed: false },
    });
    expect(rows[0]!.at).toEqual(new Date(START));
  });

  it("still audits deletions when the run then fails, and answers 500", async () => {
    await putAged(stagingKey(), 2 * 60 * MIN);
    await putAged(finalKey(), 2 * 60 * MIN);
    failFind(PRESCRIPTIONS_COLLECTION);
    expect((await call(`Bearer ${secret}`)).status).toBe(500);
    vi.restoreAllMocks();
    const rows = await auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.meta).toEqual({
      stagingDeleted: 1,
      finalDeleted: 0,
      malformed: 0,
      failed: true,
    });
  });

  it("still audits deletions when a later listing fails", async () => {
    await putAged(stagingKey(), 2 * 60 * MIN);
    const list = files.list.bind(files);
    setDepsForTests({
      files: {
        ...files,
        list: async (prefix, opts) => {
          if (prefix === "rx/") throw new Error("blob down");
          return list(prefix, opts);
        },
      },
    });
    expect((await call(`Bearer ${secret}`)).status).toBe(500);
    const rows = await auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.meta).toMatchObject({ stagingDeleted: 1, failed: true });
  });

  it("writes no audit row for a failed run that deleted nothing", async () => {
    await putAged(finalKey(), 2 * 60 * MIN);
    failFind(PRESCRIPTIONS_COLLECTION);
    expect((await call(`Bearer ${secret}`)).status).toBe(500);
    vi.restoreAllMocks();
    expect(await auditRows()).toHaveLength(0);
  });

  it("writes no audit row when nothing was deleted", async () => {
    await putAged(stagingKey(), 5 * MIN);
    expect((await call(`Bearer ${secret}`)).status).toBe(200);
    expect(await auditRows()).toHaveLength(0);
  });
});
