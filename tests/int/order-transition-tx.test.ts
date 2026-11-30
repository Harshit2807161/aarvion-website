import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AuditEntry } from "@/server/audit";
import { getDb, getMongoClient } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { withTransaction } from "@/server/db/transaction";
import { resetDepsForTests } from "@/server/deps";
import { applyTransition, ORDERS_COLLECTION, type OrderDoc } from "@/server/orders/orders";
import type { OrderEvent } from "@/server/orders/status";
import { PRESCRIPTIONS_COLLECTION, type RxDoc } from "@/server/prescriptions/prescriptions";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder } from "../helpers/orders";

/** applyTransition's Rx lock and the caller-session path. */
const AUDIT = "audit_logs";
const STAFF: AuditEntry["actor"] = { type: "user", userId: new ObjectId(), role: "admin" };
const SYSTEM: AuditEntry["actor"] = { type: "system" };
let clock: ReturnType<typeof installClock>;

beforeAll(async () => {
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  clock = installClock("2026-11-29T05:00:00Z");
  await clearCollections(ORDERS_COLLECTION, PRESCRIPTIONS_COLLECTION, AUDIT);
});

const reread = async (o: OrderDoc) =>
  (await (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION).findOne({ _id: o._id }))!;
const rxDoc = async (o: OrderDoc) =>
  (await (await getDb()).collection<RxDoc>(PRESCRIPTIONS_COLLECTION).findOne({ _id: o.rxId! }))!;
const auditCount = async () => (await getDb()).collection(AUDIT).countDocuments();

function apply(order: OrderDoc, event: OrderEvent, by: "staff" | "system" | "customer") {
  const actor =
    by === "staff"
      ? STAFF
      : by === "system"
        ? SYSTEM
        : ({ type: "user", userId: order.userId, role: "customer" } as const);
  return applyTransition({ order, event, by, actor, now: clock.now() });
}

describe("the Rx lock", () => {
  it("puts the Rx in the write set of an Rx-judging transition, and not of a refusal", async () => {
    const order = await seedOrder();
    // pack from placed is refused: our own transaction aborts, so the lock is undone.
    expect(await apply(order, { type: "pack" }, "staff")).toEqual({
      ok: false,
      error: "invalid_transition",
    });
    expect((await rxDoc(order)).lockRev).toBeUndefined();
    expect((await apply(order, { type: "confirm" }, "staff")).ok).toBe(true);
    expect((await rxDoc(order)).lockRev).toBe(1);
  });

  it("a revocation committed between the transaction's start and the lock conflicts; the retry refuses", async () => {
    const order = await seedOrder();
    let attempts = 0;
    const res = await withTransaction(async (session) => {
      attempts += 1;
      // The caller's transaction reads first, which fixes its snapshot.
      await (await getDb()).collection(ORDERS_COLLECTION).findOne({ _id: order._id }, { session });
      if (attempts === 1) {
        // A pharmacist's revocation commits after that snapshot, outside the transaction.
        await (
          await getDb()
        )
          .collection(PRESCRIPTIONS_COLLECTION)
          .updateOne({ _id: order.rxId! }, { $set: { status: "rejected" } });
      }
      return applyTransition({
        order,
        event: { type: "confirm" },
        by: "staff",
        actor: STAFF,
        now: clock.now(),
        session,
      });
    });
    // The lock write conflicted with the revocation, so the driver ran the callback again, and
    // that run read the revoked Rx.
    expect(attempts).toBe(2);
    expect(res).toEqual({ ok: false, error: "rx_not_valid" });
    expect((await reread(order)).statusHistory).toEqual([]);
    expect(await auditCount()).toBe(0);
  });

  it("a revocation that arrives after the lock waits, and applies after the confirm commits", async () => {
    // The order Phase D must handle: the order is confirmed, then its Rx is revoked.
    const order = await seedOrder();
    const events: string[] = [];
    let revocation: Promise<unknown> | undefined;
    let attempts = 0;
    const res = await withTransaction(async (session) => {
      attempts += 1;
      const r = await applyTransition({
        order,
        event: { type: "confirm" },
        by: "staff",
        actor: STAFF,
        now: clock.now(),
        session,
      });
      // The Rx is locked by this open transaction: the revocation, outside it, must wait.
      revocation ??= (async () => {
        await (
          await getDb()
        )
          .collection(PRESCRIPTIONS_COLLECTION)
          .updateOne({ _id: order.rxId! }, { $set: { status: "rejected" } });
        events.push("revoked");
      })();
      await new Promise((r) => setTimeout(r, 300));
      events.push("before commit");
      return r;
    });
    events.push("committed");
    await revocation;
    expect(attempts).toBe(1);
    expect(res.ok).toBe(true);
    expect(events).toEqual(["before commit", "committed", "revoked"]);
    expect((await reread(order)).status).toBe("confirmed");
    expect(await rxDoc(order)).toMatchObject({ status: "rejected", lockRev: 1 });
  });
});

describe("a caller's session", () => {
  it("is refused when it has no open transaction, before any write", async () => {
    const order = await seedOrder();
    const session = (await getMongoClient()).startSession();
    try {
      await expect(
        applyTransition({
          order,
          event: { type: "confirm" },
          by: "staff",
          actor: STAFF,
          now: clock.now(),
          session,
        }),
      ).rejects.toThrow(/no open transaction/);
    } finally {
      await session.endSession();
    }
    expect(await reread(order)).toEqual(order);
  });

  it("is joined: the change aborts with the caller's transaction", async () => {
    const order = await seedOrder();
    await expect(
      withTransaction(async (session) => {
        const res = await applyTransition({
          order,
          event: { type: "confirm" },
          by: "staff",
          actor: STAFF,
          now: clock.now(),
          session,
        });
        expect(res.ok).toBe(true);
        throw new Error("caller aborts");
      }),
    ).rejects.toThrow("caller aborts");
    expect(await reread(order)).toEqual(order);
    expect(await auditCount()).toBe(0);
    expect((await rxDoc(order)).lockRev).toBeUndefined();
  });
});
