import { MongoClient } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { runPnpm } from "../helpers/run-script";

let uri: string;
beforeAll(async () => {
  uri = await startMemoryReplSet();
}, 120_000);
afterAll(stopMemoryReplSet);

// Runs the real `pnpm db:indexes` exactly as a deploy step would (async: see runCommand).
function runIndexes() {
  return runPnpm(["db:indexes"], {
    ...process.env,
    MONGODB_URI: uri,
    MONGODB_DB: "indexes_script_test",
  });
}

describe("pnpm db:indexes", () => {
  it("applies indexes, and is idempotent on a second run", async () => {
    const first = await runIndexes();
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain("dev_outbox: created");

    const second = await runIndexes();
    expect(second.status, second.stderr).toBe(0);
    expect(second.stdout).toContain("dev_outbox: up to date");

    const client = await MongoClient.connect(uri);
    try {
      const indexes = await client.db("indexes_script_test").collection("dev_outbox").indexes();
      const ttl = indexes.find((i) => i.name === "expiresAt_1");
      expect(ttl?.expireAfterSeconds).toBe(0);
      // R6-I1: finalise is idempotent by slot through this partial unique index.
      const rx = await client.db("indexes_script_test").collection("prescriptions").indexes();
      expect(rx.find((i) => i.name === "stagingId_unique")).toMatchObject({
        unique: true,
        partialFilterExpression: { stagingId: { $type: "string" } },
      });
    } finally {
      await client.close();
    }
  });

  it("replaces the 3-year deletion-request TTL on a database that still has it (D1)", async () => {
    const client = await MongoClient.connect(uri);
    try {
      const db = client.db("indexes_script_test");
      await db.dropDatabase();
      const old = { name: "closedAt_ttl", expireAfterSeconds: 94_672_800 };
      await db.collection("privacy_requests").createIndex({ closedAt: 1 }, old);
      await db
        .collection("audit_logs")
        .createIndex({ at: 1 }, { name: "at_ttl", expireAfterSeconds: 252_460_800 });
      for (const said of ["dropped closedAt_ttl", "privacy_requests: up to date"]) {
        const run = await runIndexes();
        expect(run.status, run.stderr).toBe(0);
        expect(run.stdout).toContain(said);
      }
      const ttls = async (name: string) =>
        (await db.collection(name).indexes())
          .filter((x) => x.expireAfterSeconds !== undefined)
          .map((x) => [x.name, x.expireAfterSeconds]);
      expect(await ttls("privacy_requests")).toEqual([["closedAt_ttl_180d", 15_552_000]]);
      expect(await ttls("audit_logs")).toEqual([
        ["at_ttl", 252_460_800],
        ["at_ttl_account_180d", 15_552_000],
      ]);
    } finally {
      await client.close();
    }
  });
});
