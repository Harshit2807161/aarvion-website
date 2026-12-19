import { randomBytes } from "node:crypto";
import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, maxDuration } from "@/app/api/cron/retention/route";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all";
import { getDeps, resetDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import { ORDERS_COLLECTION } from "@/server/orders/orders";
import { rxUsableAt } from "@/server/orders/rules";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import { RX_RETENTION_MS } from "@/server/privacy/inventory";
import { runRetention } from "@/server/privacy/retention";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder, seedRx } from "../helpers/orders";

/** `hooks.onRxCheck` runs inside the transaction's "referenced by an order" check, once per call. */
const hooks = vi.hoisted(() => ({
  onRxCheck: null as null | ((n: number) => void | Promise<void>),
  calls: 0,
}));
vi.mock("@/server/privacy/kept", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/privacy/kept")>();
  return {
    ...actual,
    rxReferencedByOrder: async (...args: Parameters<typeof actual.rxReferencedByOrder>) => {
      hooks.calls += 1;
      await hooks.onRxCheck?.(hooks.calls);
      return actual.rxReferencedByOrder(...args);
    },
  };
});

/** The prescription retention run (H10): what it deletes, and above all what it keeps. */
const NOW = "2026-12-15T00:00:00Z";
const MONTH_MS = 30.4375 * 24 * 3_600_000;
const ago = (months: number) => new Date(new Date(NOW).getTime() - months * MONTH_MS);
const AUDIT = "audit_logs";
let clock: ReturnType<typeof installClock>;
let secret: string;

beforeAll(async () => {
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  delete process.env.CRON_SECRET;
  resetEnvForTests();
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  hooks.onRxCheck = null;
  hooks.calls = 0;
  resetDepsForTests();
  vi.restoreAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  clock = installClock(NOW);
  secret = randomBytes(32).toString("hex");
  process.env.CRON_SECRET = secret;
  resetEnvForTests();
  await clearCollections(PRESCRIPTIONS_COLLECTION, ORDERS_COLLECTION, AUDIT);
});

/** An Rx created `months` ago with a stored file. */
async function rx(
  months: number,
  status: "pending" | "approved" | "rejected",
  userId = new ObjectId(),
) {
  const doc = await seedRx(userId, {
    status,
    createdAt: ago(months),
    updatedAt: ago(months),
    // An approved Rx is eligible only once its validity has ended.
    validUntil: status === "approved" ? ago(months - 1) : null,
  });
  await getDeps().files.put(doc.file.key, new Uint8Array([1, 2, 3]), "image/webp");
  return doc;
}
const exists = async (id: ObjectId) =>
  (await (await getDb()).collection(PRESCRIPTIONS_COLLECTION).countDocuments({ _id: id })) === 1;
const fileExists = async (key: string) => (await getDeps().files.get(key)) !== null;
const auditRows = async () =>
  (await getDb()).collection(AUDIT).find({ action: "retention.run" }).toArray();

describe("runRetention", () => {
  it("keeps the period at 180 days", () => {
    expect(RX_RETENTION_MS).toBe(180 * 86_400_000);
  });

  it("deletes an unused Rx after 180 days and keeps one just under", async () => {
    const day = 86_400_000;
    const at = (days: number) => new Date(clock.now().getTime() - days * day);
    const seed = (days: number) =>
      seedRx(new ObjectId(), { status: "rejected", createdAt: at(days), updatedAt: at(days) });
    const [old, recent] = [await seed(181), await seed(179)];
    expect((await runRetention(clock.now())).deleted).toBe(1);
    expect([await exists(old._id), await exists(recent._id)]).toEqual([false, true]);
  });

  it("deletes a rejected Rx from 25 months ago with no order, and its file", async () => {
    const old = await rx(25, "rejected");
    const res = await runRetention(clock.now());
    expect(res).toEqual({ examined: 1, deleted: 1, kept: 0, files: 1, stopped: "done" });
    expect(await exists(old._id)).toBe(false);
    expect(await fileExists(old.file.key)).toBe(false);
  });

  it("keeps an approved Rx from 25 months ago that a delivered order references", async () => {
    const userId = new ObjectId();
    const old = await rx(25, "approved", userId);
    await seedOrder({ userId, rxId: old._id, status: "delivered" });
    const res = await runRetention(clock.now());
    expect(res.deleted).toBe(0);
    expect(res.files).toBe(0);
    expect(await exists(old._id)).toBe(true);
    expect(await fileExists(old.file.key)).toBe(true);
    expect(await auditRows()).toHaveLength(0);
  });

  it("keeps an Rx whose order lands between the read and the delete (the in-transaction check)", async () => {
    const userId = new ObjectId();
    const old = await rx(25, "approved", userId);
    // The candidate read sees no order; the order is inserted before the transaction's check.
    hooks.onRxCheck = async () => {
      hooks.onRxCheck = null;
      await seedOrder({ userId, rxId: old._id, status: "placed" });
    };
    const res = await runRetention(clock.now());
    expect(res).toMatchObject({ deleted: 0, kept: 1 });
    expect(await exists(old._id)).toBe(true);
  });

  it("keeps an approved Rx older than the period while its validity has not ended", async () => {
    const stillValid = await seedRx(new ObjectId(), {
      status: "approved",
      createdAt: ago(25),
      validUntil: new Date(new Date(NOW).getTime() + 30 * 86_400_000),
    });
    const ended = await seedRx(new ObjectId(), {
      status: "approved",
      createdAt: ago(25),
      validUntil: new Date(new Date(NOW).getTime() - 86_400_000),
    });
    const res = await runRetention(clock.now());
    expect(res).toMatchObject({ examined: 1, deleted: 1 });
    expect(await exists(stillValid._id)).toBe(true);
    expect(await exists(ended._id)).toBe(false);
  });

  it("deletes an unused pending Rx a day after it stops being usable, with its file", async () => {
    const days = (n: number) => new Date(clock.now().getTime() - n * 86_400_000);
    const seed = async (createdAt: Date) => {
      const doc = await seedRx(new ObjectId(), { status: "pending", rxDate: null, createdAt });
      await getDeps().files.put(doc.file.key, new Uint8Array([1]), "image/webp");
      return doc;
    };
    const gone = await seed(days(181));
    // Refused for new orders since day 180, but an order judged just before may still be committing.
    const margin = await seed(new Date(days(181).getTime() + 1));
    expect(rxUsableAt(margin, clock.now())).toBe("rx_expired");
    expect(await runRetention(clock.now())).toMatchObject({ examined: 1, deleted: 1, files: 1 });
    expect([await exists(gone._id), await exists(margin._id)]).toEqual([false, true]);
    expect(await fileExists(gone.file.key)).toBe(false);
  });

  it("keeps a pending Rx an order uses, however old", async () => {
    const userId = new ObjectId();
    const old = await rx(36, "pending", userId);
    await seedOrder({ userId, rxId: old._id, status: "placed" });
    expect(await runRetention(clock.now())).toMatchObject({ examined: 0, deleted: 0 });
    expect(await exists(old._id)).toBe(true);
  });

  it("leaves a rejected Rx from 5 months ago alone", async () => {
    const young = await rx(5, "rejected");
    expect(await runRetention(clock.now())).toMatchObject({ examined: 0, deleted: 0 });
    expect(await exists(young._id)).toBe(true);
  });

  it("is not stuck behind old Rx that are kept: the later deletable one is still reached", async () => {
    for (let i = 0; i < 3; i++) {
      const userId = new ObjectId();
      const old = await rx(40 + i, "approved", userId);
      await seedOrder({ userId, rxId: old._id, status: "delivered" });
    }
    const target = await rx(25, "rejected");
    const res = await runRetention(clock.now(), { batch: 1 });
    expect(res.deleted).toBe(1);
    expect(await exists(target._id)).toBe(false);
  });

  it("respects batch: one per run, oldest first, and the next run takes the other", async () => {
    const older = await rx(30, "rejected");
    const newer = await rx(26, "rejected");
    expect(await runRetention(clock.now(), { batch: 1 })).toMatchObject({
      examined: 1,
      deleted: 1,
    });
    expect(await exists(older._id)).toBe(false);
    expect(await exists(newer._id)).toBe(true);
    expect(await runRetention(clock.now(), { batch: 1 })).toMatchObject({ deleted: 1 });
    expect(await exists(newer._id)).toBe(false);
  });

  it("still deletes the record when the file delete fails, and counts no file", async () => {
    const old = await rx(25, "rejected");
    vi.spyOn(getDeps().files, "delete").mockRejectedValue(new Error("blob down"));
    const res = await runRetention(clock.now());
    expect(res).toMatchObject({ deleted: 1, files: 0 });
    expect(await exists(old._id)).toBe(false);
    // The error's class reaches the line (P12 M3: `err` is a reserved key the logger drops).
    const line = vi
      .mocked(console.error)
      .mock.calls.map((c) => String(c[0]))
      .find((t) => t.includes("retention file"));
    expect(JSON.parse(line!)).toMatchObject({ err: "Error" });
    expect(await fileExists(old.file.key)).toBe(true); // N8's sweep removes the orphan later
  });

  it("stops at the time budget before deleting anything more", async () => {
    const old = await rx(25, "rejected");
    expect(await runRetention(clock.now(), { budgetMs: 0 })).toMatchObject({
      deleted: 0,
      stopped: "budget",
    });
    expect(await exists(old._id)).toBe(true);
  });

  it("ends the run on a database error before any further deletion", async () => {
    const a = await rx(30, "rejected");
    const b = await rx(26, "rejected");
    hooks.onRxCheck = (n) => {
      if (n === 2) throw new Error("mongo went away");
    };
    await expect(runRetention(clock.now())).rejects.toThrow("mongo went away");
    expect(await exists(a._id)).toBe(false);
    expect(await exists(b._id)).toBe(true);
    // What was deleted before the error is still audited.
    expect(await auditRows()).toHaveLength(1);
  });

  it("writes one retention.run row with counts only, and none when nothing was deleted", async () => {
    await runRetention(clock.now());
    expect(await auditRows()).toHaveLength(0);
    await rx(25, "rejected");
    await rx(26, "rejected");
    await runRetention(clock.now());
    const rows = await auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor: { type: "system" },
      meta: { examined: 2, deleted: 2, kept: 0, files: 2 },
    });
    expect(Object.keys(rows[0]!.meta as object).sort()).toEqual([
      "deleted",
      "examined",
      "files",
      "kept",
    ]);
    expect(rows[0]!.target).toBeUndefined();
  });
});

describe("GET /api/cron/retention", () => {
  const call = (authorization?: string) =>
    GET(
      new Request("http://localhost:3000/api/cron/retention", {
        headers: authorization === undefined ? {} : { authorization },
      }),
    );

  it("allows 60 seconds", () => {
    expect(maxDuration).toBe(60);
  });

  it("answers 401 to a wrong or missing bearer, and deletes nothing", async () => {
    const old = await rx(25, "rejected");
    expect((await call("Bearer nope")).status).toBe(401);
    expect((await call()).status).toBe(401);
    expect(await exists(old._id)).toBe(true);
  });

  it("answers 500 server_misconfigured when CRON_SECRET is unset", async () => {
    delete process.env.CRON_SECRET;
    resetEnvForTests();
    const res = await call(`Bearer ${secret}`);
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: "server_misconfigured" });
  });

  it("runs the retention for the right secret and answers its counts, uncached", async () => {
    const old = await rx(25, "rejected");
    const res = await call(`Bearer ${secret}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      examined: 1,
      deleted: 1,
      kept: 0,
      files: 1,
      stopped: "done",
    });
    expect(await exists(old._id)).toBe(false);
  });
});
