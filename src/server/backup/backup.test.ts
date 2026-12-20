import { randomBytes } from "node:crypto";
import { MongoServerError, type Db, type MongoClient } from "mongodb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { exportDatabase, RAW_WARN_BYTES, runBackup } from "./backup.ts";
import type { BackupStore } from "./store.ts";

/** A database double: `orders` holds `docs`; a read in a snapshot session fails when `refuse`. */
function fakes(docs: object[], refuse = false) {
  const reads: boolean[] = [];
  const db = {
    databaseName: "aarvion_test",
    collection: (name: string) => ({
      find: (_f: object, opts: { session?: unknown }) => {
        reads.push(opts.session !== undefined);
        return (async function* () {
          if (refuse && opts.session) throw new MongoServerError({ message: "no", code: 246 });
          if (name === "orders") yield* docs;
        })();
      },
    }),
  } as unknown as Db;
  const client = { startSession: () => ({ endSession: async () => {} }) } as unknown as MongoClient;
  return { db, client, reads };
}
const memoryStore = (): BackupStore => ({
  put: async () => {},
  get: async () => null,
  delete: async () => {},
  list: async () => [],
});

afterEach(() => vi.restoreAllMocks());

describe("exportDatabase", () => {
  it("falls back to per-collection reads when the server refuses a snapshot early", async () => {
    vi.spyOn(console, "warn").mockReturnValue();
    const { db, client, reads } = fakes([{ _id: 1 }], true);
    const out = await exportDatabase(client, db);
    expect(out.consistency).toBe("per_collection");
    expect(out.counts.orders).toBe(1);
    expect(reads.filter((s) => !s).length).toBeGreaterThan(0);
  });

  it("does not run a second export when the snapshot failed after the retry budget", async () => {
    vi.spyOn(console, "warn").mockReturnValue();
    const { db, client, reads } = fakes([{ _id: 1 }], true);
    await expect(exportDatabase(client, db, -1)).rejects.toBeInstanceOf(MongoServerError);
    expect(reads.every((s) => s)).toBe(true);
  });
});

describe("runBackup size warning", () => {
  it("warns `backup large` with sizes only once the raw export passes the threshold", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue();
    vi.spyOn(console, "log").mockReturnValue();
    const run = (docs: object[]) => {
      const { db, client } = fakes(docs);
      return runBackup({ client, db, key: randomBytes(32), store: memoryStore(), now: new Date() });
    };
    await run([{ _id: 1 }]);
    expect(warn).not.toHaveBeenCalled();
    await run([{ _id: 1, big: "a".repeat(RAW_WARN_BYTES + 1) }]);
    const line = JSON.parse(String(warn.mock.calls[0]?.[0]));
    expect(line).toMatchObject({ event: "backup large" });
    expect(line.rawBytes).toBeGreaterThan(RAW_WARN_BYTES);
    expect(JSON.stringify(line)).not.toContain("aaaa");
  });
});
