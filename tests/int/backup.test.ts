import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Binary, BSON, Decimal128, Double, Int32, Long, ObjectId, type Db } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/cron/backup/route";
import {
  BACKUP_COLLECTIONS,
  pruneBackups,
  restoreArchive,
  runBackup,
} from "@/server/backup/backup";
import { backupKeyFor, createBackupStore, type BackupStore } from "@/server/backup/store";
import { getDb, getMongoClient } from "@/server/db/client";
import { resetDepsForTests } from "@/server/deps";
import { getEnv, resetEnvForTests } from "@/server/env";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";

/** The hourly backup: the cron's auth and key, export then restore, pruning, refusals. */
let secret: string;
let store: BackupStore;
const key = randomBytes(32);
const NOW = new Date("2026-12-19T05:07:00Z");
const EXACT = { promoteValues: false, promoteLongs: false } as const;
const ENV = ["CRON_SECRET", "BACKUP_KEY", "FILE_STORE", "FILE_STORE_LOCAL_DIR"];

beforeAll(() => startMemoryReplSet(), 120_000);
afterAll(async () => {
  for (const k of ENV) delete process.env[k];
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  vi.restoreAllMocks();
  for (const level of ["log", "warn", "error"] as const) vi.spyOn(console, level).mockReturnValue();
  const dir = await mkdtemp(join(tmpdir(), "aarvion-backup-"));
  secret = randomBytes(32).toString("hex");
  const values = [secret, key.toString("base64"), "local", dir];
  ENV.forEach((k, i) => (process.env[k] = values[i]));
  resetEnvForTests();
  resetDepsForTests();
  store = (await createBackupStore(getEnv()))!;
  await clearCollections(...BACKUP_COLLECTIONS, "sessions");
  return () => rm(dir, { recursive: true, force: true });
});

const CRON_URL = "http://localhost/api/cron/backup";
const call = (auth?: string) =>
  GET(new Request(CRON_URL, { headers: auth ? { authorization: auth } : {} }));
const scratch = async (name: string) => (await getMongoClient()).db(name); // fresh per run

/** Every type a store document uses, and the awkward ones it might. */
async function seed(db: Db) {
  await db.collection("orders").insertOne({
    _id: new ObjectId(),
    createdAt: new Date("2026-12-19T04:59:59.999Z"),
    totalPaise: new Int32(41_200),
    big: Long.fromString("9007199254740993"),
    ratio: new Double(1),
    gst: Decimal128.fromString("12.50"),
    lines: [{ productId: new ObjectId(), note: "line\nbreak \u2028 \u2029 ✓" }],
    rx: null,
    raw: new Binary(Buffer.from([0, 1, 2, 255])),
  });
  await db.collection("users").insertOne({ _id: new ObjectId(), role: "customer" });
  await db.collection("counters").insertOne({ _id: "orders:2612" as never, seq: 1 });
  await db.collection("sessions").insertOne({ _id: new ObjectId(), tokenHash: "x" });
  const audit = Array.from({ length: 1_234 }, (_, i) => ({ _id: new ObjectId(), at: new Date(i) }));
  await db.collection("audit_logs").insertMany(audit);
}

const dump = async (db: Db, c: string) =>
  BSON.EJSON.stringify(await db.collection(c).find({}, EXACT).sort({ _id: 1 }).toArray(), {
    relaxed: false,
  });

async function backupNow(): Promise<Buffer> {
  await runBackup({ client: await getMongoClient(), db: await getDb(), key, store, now: NOW });
  return (await store.get((await store.list()).at(-1)!.key))!;
}

describe("GET /api/cron/backup", () => {
  it("stores one archive for the right Bearer secret and answers counts, size and time", async () => {
    await seed(await getDb());
    const res = await call(`Bearer ${secret}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body).toMatchObject({ documents: 1_237, consistency: "snapshot", pruned: 0 });
    expect(body.bytes).toBeGreaterThan(1_000);
    expect(await store.list()).toHaveLength(1);
  });

  it("answers 401 to a missing or wrong secret and stores nothing", async () => {
    expect((await call()).status).toBe(401);
    expect((await call(`Bearer ${randomBytes(32).toString("hex")}`)).status).toBe(401);
    expect(await store.list()).toEqual([]);
  });

  it("does nothing without BACKUP_KEY, and says so in its log", async () => {
    delete process.env.BACKUP_KEY;
    expect(await (await call(`Bearer ${secret}`)).json()).toEqual({ skipped: "no_key" });
    expect(await store.list()).toEqual([]);
    expect(String(vi.mocked(console.warn).mock.calls[0]?.[0])).toContain('"backup skipped"');
  });

  it("does nothing on a Preview without the backup store's token", async () => {
    process.env.VERCEL_ENV = "preview";
    resetEnvForTests();
    expect(await (await call(`Bearer ${secret}`)).json()).toEqual({ skipped: "no_store" });
    delete process.env.VERCEL_ENV;
  });
});

describe("export and restore", () => {
  it("restores every document identically: dates, ObjectIds, decimals and number types", async () => {
    const live = await getDb();
    await seed(live);
    const target = await scratch("aarvion_backup_restore");
    const header = await restoreArchive({ key, file: await backupNow(), target });
    expect(header.counts).toMatchObject({ orders: 1, users: 1, counters: 1, audit_logs: 1_234 });
    for (const c of BACKUP_COLLECTIONS) expect(await dump(target, c), c).toBe(await dump(live, c));
    const order = await target.collection("orders").findOne({}, EXACT);
    expect(order!.gst).toBeInstanceOf(Decimal128);
    expect(order!.big).toBeInstanceOf(Long);
    expect(await target.collection("sessions").countDocuments()).toBe(0); // never backed up
  });

  it("refuses a non-empty target unless replace, then replaces it", async () => {
    await seed(await getDb());
    const file = await backupNow();
    const target = await scratch("aarvion_backup_replace");
    await target.collection("orders").insertOne({ stray: true });
    await expect(restoreArchive({ key, file, target })).rejects.toThrow("target_not_empty");
    await restoreArchive({ key, file, target, replace: true });
    expect(await target.collection("orders").countDocuments({ stray: true })).toBe(0);
    expect(await target.collection("orders").countDocuments()).toBe(1);
  });

  it("refuses aarvion_prod without confirmProduction, and another key, writing nothing", async () => {
    const file = await backupNow();
    const prod = (await getMongoClient()).db("aarvion_prod");
    await expect(restoreArchive({ key, file, target: prod })).rejects.toThrow(
      "production_confirm_required",
    );
    const other = await scratch("aarvion_backup_wrongkey");
    await expect(restoreArchive({ key: randomBytes(32), file, target: other })).rejects.toThrow(
      "wrong_key",
    );
    expect(await prod.listCollections().toArray()).toEqual([]);
    expect(await other.listCollections().toArray()).toEqual([]);
  });
});

describe("pruning", () => {
  const put = (at: string) => store.put(backupKeyFor(new Date(at)), [Buffer.from("x")]);

  it("deletes archives over 7 days less an hour old, so none outlives 7 days", async () => {
    for (const at of ["2026-12-12T05:07:00Z", "2026-12-12T06:06:59Z", "2026-12-12T06:07:00Z"]) {
      await put(at);
    }
    expect(await pruneBackups(store, NOW)).toEqual({ pruned: 2, pruneFailed: 0 });
    expect((await store.list()).map((i) => i.at.toISOString())).toEqual([
      "2026-12-12T06:07:00.000Z", // 6 days 23 hours: kept, and the next run deletes it
    ]);
  });

  it("is best effort: a failed delete is counted and the run still stores its archive", async () => {
    await put("2026-12-01T00:00:00Z");
    const flaky: BackupStore = { ...store, delete: () => Promise.reject(new Error("blob down")) };
    const client = await getMongoClient();
    const run = await runBackup({ client, db: await getDb(), key, store: flaky, now: NOW });
    expect(run).toMatchObject({ pruned: 0, pruneFailed: 1 });
    expect(await store.list()).toHaveLength(2);
  });
});
