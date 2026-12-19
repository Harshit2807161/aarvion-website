import { MongoClient } from "mongodb";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "@/server/db/client";
import { ensureIndexes, findIndexDrift, registerIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetEnvForTests } from "@/server/env";
import { startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { runPnpm } from "../helpers/run-script";

let uri: string;
beforeAll(async () => {
  uri = await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(stopMemoryReplSet);

// Every test leaves the database matching the registry again.
afterEach(async () => {
  vi.unstubAllEnvs();
  resetEnvForTests();
  const db = await getDb();
  await ensureIndexes(db); // a test may have dropped a whole collection
  for (const [collection, name] of [
    ["sessions", "foo_1"],
    ["notifications", "expiresAt_ttl"],
    ["audit_logs", "at_id"],
  ] as const) {
    const live = await db.collection(collection).indexes();
    if (live.some((i) => i.name === name)) await db.collection(collection).dropIndex(name);
  }
  await ensureIndexes(db);
});

describe("ensureIndexes with a superseded index", () => {
  it("lets two runs at once replace it: the one that finds it already dropped goes on", async () => {
    const col = (await getDb()).collection("privacy_requests");
    await col.dropIndex("closedAt_ttl_180d");
    const old = { name: "closedAt_ttl", expireAfterSeconds: 94_672_800 };
    await col.createIndex({ closedAt: 1 }, old);
    await Promise.all([ensureIndexes(await getDb()), ensureIndexes(await getDb())]);
    const names = (await col.indexes()).map((x) => x.name);
    expect(names).toContain("closedAt_ttl_180d");
    expect(names).not.toContain("closedAt_ttl");
  });
});

describe("findIndexDrift", () => {
  it("finds nothing right after ensureIndexes", async () => {
    expect(await findIndexDrift(await getDb())).toEqual([]);
  });

  it("reports a dropped index as missing", async () => {
    const db = await getDb();
    await db.collection("audit_logs").dropIndex("at_id");
    expect(await findIndexDrift(db)).toEqual([
      expect.objectContaining({ collection: "audit_logs", name: "at_id", problem: "missing" }),
    ]);
  });

  it("reports a TTL recreated with another expireAfterSeconds as options_differ", async () => {
    const db = await getDb();
    const notifications = db.collection("notifications");
    await notifications.dropIndex("expiresAt_ttl");
    await notifications.createIndex(
      { expiresAt: 1 },
      { name: "expiresAt_ttl", expireAfterSeconds: 5 },
    );
    const drift = await findIndexDrift(db);
    expect(drift).toEqual([
      expect.objectContaining({
        collection: "notifications",
        name: "expiresAt_ttl",
        problem: "options_differ",
      }),
    ]);
    expect(drift[0]!.detail).toContain("expireAfterSeconds");
  });

  it("reports the same name on other keys as key_differs", async () => {
    const db = await getDb();
    await db.collection("notifications").dropIndex("expiresAt_ttl");
    await db
      .collection("notifications")
      .createIndex({ createdAt: 1 }, { name: "expiresAt_ttl", expireAfterSeconds: 0 });
    expect(await findIndexDrift(db)).toEqual([
      expect.objectContaining({
        collection: "notifications",
        name: "expiresAt_ttl",
        problem: "key_differs",
      }),
    ]);
  });

  it("reports an index nobody registered, and never the _id_ index", async () => {
    const db = await getDb();
    await db.collection("sessions").createIndex({ foo: 1 }, { name: "foo_1" });
    expect(await findIndexDrift(db)).toEqual([
      expect.objectContaining({ collection: "sessions", name: "foo_1", problem: "unregistered" }),
    ]);
  });

  it("reports a registered collection that does not exist yet as all missing", async () => {
    const db = await getDb();
    await db.dropCollection("sessions");
    const drift = await findIndexDrift(db);
    expect(drift.length).toBeGreaterThan(0);
    expect(drift.every((d) => d.collection === "sessions" && d.problem === "missing")).toBe(true);
  });

  it("skips the dev_* collections where mocks are forbidden, like ensureIndexes", async () => {
    const db = await getDb();
    await db.collection("dev_outbox").dropIndex("expiresAt_1");
    expect((await findIndexDrift(db)).map((d) => d.collection)).toEqual(["dev_outbox"]);
    vi.stubEnv("VERCEL_ENV", "production");
    resetEnvForTests();
    expect(await findIndexDrift(db)).toEqual([]);
    vi.unstubAllEnvs();
    resetEnvForTests();
    await ensureIndexes(db);
  });
});

describe("findIndexDrift: options", () => {
  // The registry has no sparse index and few partial ones, so register a probe collection. Each
  // case builds the live index with other options, then drops the collection so the afterEach's
  // ensureIndexes recreates it as registered.
  const PROBE = "drift_probe";
  registerIndexes(PROBE, [
    { key: { u: 1 }, name: "u_unique", unique: true },
    { key: { s: 1 }, name: "s_sparse", sparse: true },
    {
      key: { p: 1 },
      name: "p_partial",
      partialFilterExpression: { p: { $type: "string" } },
    },
    {
      key: { q: 1 },
      name: "q_partial",
      partialFilterExpression: { q: { $exists: true }, r: { $exists: true } },
    },
  ]);

  type Live = [Record<string, 1>, Record<string, unknown> & { name: string }];
  async function liveWith(...specs: Live[]) {
    const db = await getDb();
    await db.dropCollection(PROBE).catch(() => undefined);
    for (const [key, options] of specs) await db.collection(PROBE).createIndex(key, options);
    return db;
  }

  it("reports unique, sparse and partial-filter differences as options_differ", async () => {
    const db = await liveWith(
      [{ u: 1 }, { name: "u_unique" }],
      [{ s: 1 }, { name: "s_sparse" }],
      [{ p: 1 }, { name: "p_partial", partialFilterExpression: { p: { $type: "number" } } }],
      [
        { q: 1 },
        // The same filter with its keys in the other order is not drift.
        {
          name: "q_partial",
          partialFilterExpression: { r: { $exists: true }, q: { $exists: true } },
        },
      ],
    );
    try {
      const drift = await findIndexDrift(db);
      expect(drift.map((d) => `${d.name}:${d.problem}`)).toEqual([
        "u_unique:options_differ",
        "s_sparse:options_differ",
        "p_partial:options_differ",
      ]);
      const detail = (name: string) => drift.find((d) => d.name === name)!.detail;
      expect(detail("u_unique")).toContain("unique");
      expect(detail("s_sparse")).toContain("sparse");
      expect(detail("p_partial")).toContain("partialFilterExpression");
    } finally {
      await db.dropCollection(PROBE);
    }
  });
});

describe("pnpm db:indexes --check", () => {
  const check = (dbName: string, ...extra: string[]) =>
    runPnpm(["db:indexes", "--check", ...extra], {
      ...process.env,
      MONGODB_URI: uri,
      MONGODB_DB: dbName,
    });
  const indexNames = async (dbName: string, collection: string) => {
    const client = await MongoClient.connect(uri);
    try {
      return (await client.db(dbName).collection(collection).indexes()).map((i) => i.name);
    } finally {
      await client.close();
    }
  };

  it("exits 1 on drift, prints each one, and writes nothing", async () => {
    const dbName = "indexes_check_test";
    const client = await MongoClient.connect(uri);
    try {
      // An empty database: every registered index is missing, and --check must create none.
      const empty = await check(dbName);
      expect(empty.status, empty.stderr).toBe(1);
      expect(empty.stdout).toContain("sessions: missing");
      expect(await client.db(dbName).listCollections().toArray()).toEqual([]);

      // A stray index stays reported and stays in place (no collection's indexes change).
      await client.db(dbName).collection("sessions").createIndex({ foo: 1 }, { name: "foo_1" });
      const before = await indexNames(dbName, "sessions");
      const stray = await check(dbName);
      expect(stray.status, stray.stderr).toBe(1);
      expect(stray.stdout).toContain("sessions: unregistered foo_1");
      expect(await indexNames(dbName, "sessions")).toEqual(before);
    } finally {
      await client.close();
    }
  }, 120_000);

  it("exits 0 once the registered indexes are in place", async () => {
    const dbName = "indexes_check_clean";
    const apply = await runPnpm(["db:indexes"], {
      ...process.env,
      MONGODB_URI: uri,
      MONGODB_DB: dbName,
    });
    expect(apply.status, apply.stderr).toBe(0);
    const ok = await check(dbName);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain("match the registry");
  }, 120_000);
});
