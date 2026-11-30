import { ClientSession, Collection, MongoServerError, ObjectId } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditEntry } from "@/server/audit";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { withTransaction } from "@/server/db/transaction";
import { resetDepsForTests } from "@/server/deps";
import {
  applyTransition,
  findOrderByGatewayOrderId,
  findOrderByKey,
  findOrderForUser,
  getRxSnapshot,
  listOrdersForUser,
  ORDERS_COLLECTION,
  type OrderDoc,
} from "@/server/orders/orders";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder } from "../helpers/orders";

const AUDIT = "audit_logs";
const STAFF: AuditEntry["actor"] = { type: "user", userId: new ObjectId(), role: "admin" };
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
afterEach(() => {
  vi.restoreAllMocks();
});

const db = getDb;
const reread = async (o: OrderDoc) =>
  (await (await db()).collection<OrderDoc>(ORDERS_COLLECTION).findOne({ _id: o._id }))!;
const auditRows = async () => (await db()).collection(AUDIT).find().toArray();

function confirm(order: OrderDoc) {
  clock.advance(60_000);
  return applyTransition({
    order,
    event: { type: "confirm" },
    by: "staff",
    actor: STAFF,
    now: clock.now(),
  });
}

const PAID_PREPAID: OrderDoc["payment"] = {
  method: "prepaid",
  status: "paid",
  gatewayOrderId: "order_test_1",
  paymentId: "pay_test_1",
  paidAt: new Date("2026-11-29T04:00:00Z"),
  codCollectedAt: null,
  refund: null,
};

describe("withTransaction", () => {
  it("leaves no document when the callback throws after an insert", async () => {
    await expect(
      withTransaction(async (session) => {
        await (await db()).collection("tx_probe").insertOne({ a: 1 }, { session });
        throw new Error("abort");
      }),
    ).rejects.toThrow("abort");
    expect(await (await db()).collection("tx_probe").countDocuments()).toBe(0);
  });

  it("returns the callback's value", async () => {
    expect(await withTransaction(async () => 42)).toBe(42);
  });
});

describe("applyTransition", () => {
  it("confirms a placed COD order with a valid Rx: one history entry, one audit row", async () => {
    const order = await seedOrder();
    const res = await confirm(order);
    expect(res).toMatchObject({ ok: true, effects: [] });
    if (!res.ok) throw new Error("unreachable");
    expect(res.order.status).toBe("confirmed");
    expect(res.order.updatedAt).toEqual(clock.now());
    expect(res.order.rev).toBe(1);
    expect(res.order.statusHistory).toEqual([
      { from: "placed", to: "confirmed", at: clock.now(), by: "staff" },
    ]);
    expect(await reread(order)).toEqual(res.order);
    const rows = await auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "order.status",
      at: clock.now(),
      actor: STAFF,
      target: { type: "order", id: order._id.toHexString() },
      meta: { from: "placed", to: "confirmed", by: "staff" },
    });
    // Ids, codes and flags only: no address or patient field reaches the audit row.
    expect(JSON.stringify(rows[0])).not.toMatch(/Test Customer|9876543210|Test Patient/);
  });

  it("lets exactly one of two overlapping confirms win; the other is a conflict", async () => {
    const order = await seedOrder();
    // A barrier: the first order write waits until the second has started, so the two
    // transactions overlap and the loser takes the write-conflict retry, not just a filter miss.
    const real = Collection.prototype.findOneAndUpdate;
    let arrived = 0;
    let release!: () => void;
    const bothStarted = new Promise<void>((r) => (release = r));
    vi.spyOn(Collection.prototype, "findOneAndUpdate").mockImplementation(async function (
      this: InstanceType<typeof Collection>,
      ...args: unknown[]
    ) {
      if (this.collectionName === ORDERS_COLLECTION && ++arrived <= 2) {
        if (arrived === 2) release();
        await bothStarted;
      }
      return (real as (...a: unknown[]) => unknown).apply(this, args);
    } as typeof real);
    clock.advance(60_000);
    const run = () =>
      applyTransition({
        order,
        event: { type: "confirm" },
        by: "staff",
        actor: STAFF,
        now: clock.now(),
      });
    const results = await Promise.all([run(), run()]);
    expect(arrived).toBeGreaterThanOrEqual(2);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, error: "conflict" }]);
    expect((await reread(order)).statusHistory).toHaveLength(1);
    expect(await auditRows()).toHaveLength(1);
  });

  it("refuses a stale read even when the status still matches (rev moved)", async () => {
    const order = await seedOrder();
    // Another write in the same millisecond: only rev tells the two versions apart.
    await (
      await db()
    )
      .collection<OrderDoc>(ORDERS_COLLECTION)
      .updateOne({ _id: order._id }, { $inc: { rev: 1 } });
    expect(await confirm(order)).toEqual({ ok: false, error: "conflict" });
    expect(await auditRows()).toHaveLength(0);
  });

  it("holds a paid prepaid order and flags the refund in the same write", async () => {
    const order = await seedOrder({ payment: PAID_PREPAID });
    clock.advance(60_000);
    const res = await applyTransition({
      order,
      event: { type: "hold", reason: "rx_rejected" },
      by: "staff",
      actor: STAFF,
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: true, effects: ["flag_refund"] });
    if (!res.ok) throw new Error("unreachable");
    expect(res.order.status).toBe("on_hold");
    expect(res.order.payment).toEqual({
      ...PAID_PREPAID,
      status: "refund_pending",
      refund: { id: null, claimUntil: null, requestedAt: null, processedAt: null },
    });
    expect(res.order.statusHistory[0]).toMatchObject({ reason: "rx_rejected" });

    // Resuming the held order returns the payment to paid and keeps the refund record.
    clock.advance(60_000);
    const resumed = await applyTransition({
      order: res.order,
      event: { type: "confirm" },
      by: "staff",
      actor: STAFF,
      now: clock.now(),
    });
    expect(resumed).toMatchObject({ ok: true, effects: ["unflag_refund"] });
    if (!resumed.ok) throw new Error("unreachable");
    expect(resumed.order.payment.status).toBe("paid");
  });

  it("refuses when a revocation committed before the transition read the Rx", async () => {
    const order = await seedOrder();
    // The caller read the order while the Rx was approved; a pharmacist revokes it, then confirm.
    await (
      await db()
    )
      .collection(PRESCRIPTIONS_COLLECTION)
      .updateOne({ _id: order.rxId! }, { $set: { status: "rejected" } });
    expect(await confirm(order)).toEqual({ ok: false, error: "rx_not_valid" });
    expect(await reread(order)).toEqual(order);
    expect(await auditRows()).toHaveLength(0);
  });

  it("decides again with the Rx read in the retry when a revocation conflicts mid-transaction", async () => {
    const order = await seedOrder();
    const real = Collection.prototype.findOneAndUpdate;
    let orderWrites = 0;
    vi.spyOn(Collection.prototype, "findOneAndUpdate").mockImplementation(async function (
      this: InstanceType<typeof Collection>,
      ...args: unknown[]
    ) {
      if (this.collectionName === ORDERS_COLLECTION && ++orderWrites === 1) {
        // After this transaction read the Rx as approved, a revocation commits together with
        // another write to the order (which bumps rev): the order write then conflicts.
        const d = await db();
        await d
          .collection(PRESCRIPTIONS_COLLECTION)
          .updateOne({ _id: order.rxId! }, { $set: { status: "rejected" } });
        await d.collection(ORDERS_COLLECTION).updateOne({ _id: order._id }, { $inc: { rev: 1 } });
      }
      return (real as (...a: unknown[]) => unknown).apply(this, args);
    } as typeof real);
    // The driver retries on the write conflict; the retry reads the revoked Rx and refuses.
    expect(await confirm(order)).toEqual({ ok: false, error: "rx_not_valid" });
    expect(orderWrites).toBe(1);
    expect((await reread(order)).statusHistory).toEqual([]);
    expect(await auditRows()).toHaveLength(0);
  });

  it("cancels a refund_pending order with the refund effect, keeping its refund record", async () => {
    const refund = { id: "rfnd_1", claimUntil: null, requestedAt: clock.now(), processedAt: null };
    const order = await seedOrder({
      status: "on_hold",
      payment: { ...PAID_PREPAID, status: "refund_pending", refund },
    });
    const res = await applyTransition({
      order,
      event: { type: "cancel", reason: "prescription_changed" },
      by: "customer",
      actor: { type: "user", userId: order.userId, role: "customer" },
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: true, effects: ["refund"] });
    if (!res.ok) throw new Error(res.error);
    expect(res.order.payment).toMatchObject({ status: "refund_pending", refund });
  });

  it("refuses an order whose Rx was deleted (rx_not_valid) and writes nothing", async () => {
    const order = await seedOrder();
    await (await db()).collection(PRESCRIPTIONS_COLLECTION).deleteOne({ _id: order.rxId! });
    expect(await confirm(order)).toEqual({ ok: false, error: "rx_not_valid" });
    expect(await reread(order)).toEqual(order);
    expect(await auditRows()).toHaveLength(0);
  });

  it("refuses an illegal transition (invalid_transition) and writes nothing", async () => {
    const order = await seedOrder();
    const res = await applyTransition({
      order,
      event: { type: "deliver" },
      by: "staff",
      actor: STAFF,
      now: clock.now(),
    });
    expect(res).toEqual({ ok: false, error: "invalid_transition" });
    expect(await reread(order)).toEqual(order);
    expect(await auditRows()).toHaveLength(0);
  });

  it("aborts the status change when the audit insert fails", async () => {
    const order = await seedOrder();
    const real = Collection.prototype.insertOne;
    vi.spyOn(Collection.prototype, "insertOne").mockImplementation(function (
      this: InstanceType<typeof Collection>,
      ...args: Parameters<typeof real>
    ) {
      if (this.collectionName === AUDIT) return Promise.reject(new Error("audit down"));
      return real.apply(this, args);
    } as typeof real);
    await expect(confirm(order)).rejects.toThrow("audit down");
    expect(await reread(order)).toEqual(order);
    expect(await auditRows()).toHaveLength(0);
  });

  it("rethrows an unknown commit result and keeps what landed; a retry is a conflict", async () => {
    const order = await seedOrder();
    const real = ClientSession.prototype.commitTransaction;
    vi.spyOn(ClientSession.prototype, "commitTransaction").mockImplementation(async function (
      this: InstanceType<typeof ClientSession>,
    ) {
      await real.call(this);
      // MaxTimeMSExpired with the label: the driver does not retry it, so withTransaction throws.
      const e = new MongoServerError({ message: "commit timed out", code: 50 });
      e.addErrorLabel("UnknownTransactionCommitResult");
      throw e;
    });
    await expect(confirm(order)).rejects.toThrow("commit timed out");
    vi.restoreAllMocks();
    // The commit had landed: the state is kept, not compensated.
    expect((await reread(order)).status).toBe("confirmed");
    expect(await auditRows()).toHaveLength(1);
    // A blind retry with the stale read cannot apply the change (or its effects) twice.
    expect(await confirm(order)).toEqual({ ok: false, error: "conflict" });
    expect((await reread(order)).statusHistory).toHaveLength(1);
  });
});

describe("reads", () => {
  it("finds by number only for the owner, by key and by gateway order id", async () => {
    const order = await seedOrder({ payment: PAID_PREPAID });
    expect(await findOrderForUser(order.number, order.userId)).toEqual(order);
    expect(await findOrderForUser(order.number, new ObjectId())).toBeNull();
    expect(await findOrderByKey(order.userId, order.idempotencyKey)).toEqual(order);
    expect(await findOrderByGatewayOrderId("order_test_1")).toEqual(order);
    expect(await findOrderByGatewayOrderId("order_other")).toBeNull();
  });

  it("lists a user's orders newest first", async () => {
    const userId = new ObjectId();
    const first = await seedOrder({ userId });
    clock.advance(1000);
    const second = await seedOrder({ userId });
    await seedOrder();
    expect((await listOrdersForUser(userId)).map((o) => o.number)).toEqual([
      second.number,
      first.number,
    ]);
  });

  it("snapshots the Rx: none attached is null, a missing record is rejected", async () => {
    expect(await getRxSnapshot(null)).toBeNull();
    expect(await getRxSnapshot(new ObjectId())).toEqual({
      status: "rejected",
      rxDate: null,
      validUntil: null,
    });
  });
});

describe("insertOrder", () => {
  it("refuses a new order whose rev is not 0", async () => {
    await expect(seedOrder({ rev: 1 })).rejects.toThrow(/rev 0/);
    expect(await (await db()).collection(ORDERS_COLLECTION).countDocuments()).toBe(0);
  });
});

describe("indexes", () => {
  const isDup = (e: unknown) => e instanceof MongoServerError && e.code === 11000;

  it("refuses a second order with the same (userId, idempotencyKey) or number", async () => {
    const order = await seedOrder();
    const sameKey = seedOrder({ userId: order.userId, idempotencyKey: order.idempotencyKey });
    await expect(sameKey).rejects.toSatisfy(isDup);
    await expect(seedOrder({ number: order.number })).rejects.toSatisfy(isDup);
  });

  it("allows many orders without a gateway order id, but not two with the same one", async () => {
    await seedOrder();
    await seedOrder();
    await seedOrder({ payment: PAID_PREPAID });
    await expect(seedOrder({ payment: PAID_PREPAID })).rejects.toSatisfy(isDup);
  });
});
