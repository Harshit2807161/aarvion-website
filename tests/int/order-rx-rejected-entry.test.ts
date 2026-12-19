import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditEntry } from "@/server/audit";
import { USERS_COLLECTION } from "@/server/auth/users";
import { CARTS_COLLECTION, readCart } from "@/server/cart/carts";
import { CATEGORIES_COLLECTION, PRODUCTS_COLLECTION } from "@/server/catalogue/collections";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import { NOTIFICATIONS_COLLECTION, type NotificationDoc } from "@/server/notifications/outbox";
import {
  applyTransition,
  ORDERS_COLLECTION,
  RX_NOT_APPROVED_HOLD_REASON,
  type OrderDoc,
} from "@/server/orders/orders";
import { placeOrder } from "@/server/orders/place";
import { PRESCRIPTIONS_COLLECTION, type RxDoc } from "@/server/prescriptions/prescriptions";
import { createFakePayments, FAKE_GATEWAY_COLLECTION } from "@/server/providers/fake-payments";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { addVerifiedEmail, placeInput, seedOrder, seedRx, seedShopper } from "../helpers/orders";

/**
 * An order that goes live after its Rx was rejected (D4 review I1): a prepaid payment captured
 * after the rejection, or a COD placement whose transaction runs after it. Both read the Rx under
 * the Rx lock inside their own transaction and land the order `on_hold` with
 * `prescription_not_approved`, so the customer gets `rx_rejected` and reconcile's 7-day
 * auto-cancel (with refund) applies. A rejection that commits after them is the decision's
 * cascade (`admin/rx-review.ts`).
 */
const hooks = vi.hoisted(() => ({ beforeNumber: null as null | (() => Promise<void>) }));
vi.mock("@/server/orders/order-number", async (orig) => {
  const real = await orig<typeof import("@/server/orders/order-number")>();
  return {
    ...real,
    nextOrderNumber: async (now: Date) => {
      await hooks.beforeNumber?.();
      return real.nextOrderNumber(now);
    },
  };
});

const AUDIT = "audit_logs";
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
  resetDepsForTests();
  hooks.beforeNumber = null;
  clock = installClock("2026-11-27T06:00:00Z");
  setDepsForTests({ payments: createFakePayments() });
  await clearCollections(
    ...[PRODUCTS_COLLECTION, CATEGORIES_COLLECTION, CARTS_COLLECTION, ORDERS_COLLECTION],
    ...[PRESCRIPTIONS_COLLECTION, USERS_COLLECTION, AUDIT, FAKE_GATEWAY_COLLECTION],
    NOTIFICATIONS_COLLECTION,
  );
});

const db = async () => getDb();
const reread = async (id: ObjectId) =>
  (await (await db()).collection<OrderDoc>(ORDERS_COLLECTION).findOne({ _id: id }))!;
const rxDoc = async (id: ObjectId) =>
  (await (await db()).collection<RxDoc>(PRESCRIPTIONS_COLLECTION).findOne({ _id: id }))!;
const rejectRx = async (id: ObjectId) =>
  (await db())
    .collection(PRESCRIPTIONS_COLLECTION)
    .updateOne({ _id: id }, { $set: { status: "rejected" } });
const outbox = async (orderId: ObjectId) =>
  (
    await (
      await db()
    )
      .collection<NotificationDoc>(NOTIFICATIONS_COLLECTION)
      .find({ orderId })
      .toArray()
  )
    .map((n) => `${n.type}:${n.channel}`)
    .sort();
const statusRows = async (orderId: ObjectId) =>
  (await db())
    .collection<AuditEntry>(AUDIT)
    .find({ action: "order.status", "target.id": orderId.toHexString() })
    .toArray();

/** A prepaid order waiting for its payment, on a pending Rx (usable at placement). */
async function pendingPayment(): Promise<OrderDoc> {
  const rx = await seedRx(new ObjectId(), { status: "pending", rxDate: null, validUntil: null });
  return seedOrder({
    userId: rx.userId,
    rxId: rx._id,
    status: "pending_payment",
    payment: {
      method: "prepaid",
      status: "pending",
      gatewayOrderId: `order_entry_${rx._id.toHexString()}`,
      paymentId: null,
      paidAt: null,
      codCollectedAt: null,
      refund: null,
    },
  });
}

const capture = (order: OrderDoc) =>
  applyTransition({
    order,
    event: { type: "payment_captured", paymentId: "pay_entry1", paidAt: clock.now() },
    by: "system",
    actor: SYSTEM,
    now: clock.now(),
  });

describe("a payment captured after the Rx was rejected", () => {
  it("places the order and holds it in the same transaction, with the refund flagged", async () => {
    const order = await pendingPayment();
    await rejectRx(order.rxId!);

    const res = await capture(order);

    expect(res.ok).toBe(true);
    expect(res.ok && res.effects).toEqual(["flag_refund"]);
    const held = await reread(order._id);
    expect(held).toMatchObject({
      status: "on_hold",
      rev: 2,
      payment: { status: "refund_pending", paymentId: "pay_entry1" },
    });
    expect(held.statusHistory).toEqual([
      { from: "pending_payment", to: "placed", at: clock.now(), by: "system" },
      {
        from: "placed",
        to: "on_hold",
        at: clock.now(),
        by: "system",
        reason: RX_NOT_APPROVED_HOLD_REASON,
      },
    ]);
    expect(res.ok && res.order).toEqual(held);
    expect(RX_NOT_APPROVED_HOLD_REASON).toBe("prescription_not_approved");
    // The capture read the Rx under its lock.
    expect((await rxDoc(order.rxId!)).lockRev).toBe(1);
    expect((await statusRows(order._id)).map((r) => r.meta)).toEqual([
      { from: "pending_payment", to: "placed", by: "system" },
      { from: "placed", to: "on_hold", by: "system" },
    ]);
    expect(await outbox(order._id)).toEqual([
      "order_placed:email",
      "order_placed:sms",
      "rx_rejected:email",
      "rx_rejected:sms",
    ]);
  });

  it("leaves an order on a pending Rx placed (the pharmacist decides later)", async () => {
    const order = await pendingPayment();
    const res = await capture(order);
    expect(res.ok && res.effects).toEqual([]);
    expect(await reread(order._id)).toMatchObject({ status: "placed", rev: 1 });
    expect((await rxDoc(order.rxId!)).lockRev).toBe(1);
    expect(await outbox(order._id)).toEqual(["order_placed:email", "order_placed:sms"]);
  });

  it("holds when the Rx record is missing (fail closed)", async () => {
    const order = await pendingPayment();
    await (await db()).collection(PRESCRIPTIONS_COLLECTION).deleteOne({ _id: order.rxId! });
    expect((await capture(order)).ok).toBe(true);
    expect((await reread(order._id)).status).toBe("on_hold");
  });
});

describe("a COD placement whose Rx is rejected after the checks", () => {
  it("lands the order on hold in the placement's own transaction", async () => {
    const s = await seedShopper();
    await addVerifiedEmail(s.user._id); // both channels: this test lists both messages
    // The rejection commits after placement judged the Rx usable, before its transaction.
    hooks.beforeNumber = async () => {
      await rejectRx(s.rx._id);
    };
    const res = await placeOrder({ user: s.user, input: await placeInput(s), now: clock.now() });
    expect(res).toMatchObject({ ok: true, replay: false });
    if (!res.ok) return;
    const held = await reread(res.order._id);
    expect(res.order).toEqual(held);
    expect(held).toMatchObject({ status: "on_hold", rev: 1, payment: { status: "pending" } });
    expect(held.statusHistory).toEqual([
      {
        from: "placed",
        to: "on_hold",
        at: clock.now(),
        by: "system",
        reason: RX_NOT_APPROVED_HOLD_REASON,
      },
    ]);
    expect(await outbox(held._id)).toEqual([
      "order_placed:email",
      "order_placed:sms",
      "rx_rejected:email",
      "rx_rejected:sms",
    ]);
    // The placement still committed as a whole: the cart is cleared, both rows are written.
    expect(await readCart(s.user._id)).toMatchObject({ lines: [] });
    expect(await statusRows(held._id)).toHaveLength(1);
  });

  it("takes the Rx lock, so a concurrent decision conflicts with it", async () => {
    const s = await seedShopper();
    const res = await placeOrder({ user: s.user, input: await placeInput(s), now: clock.now() });
    expect(res.ok && res.order.status).toBe("placed");
    expect((await rxDoc(s.rx._id)).lockRev).toBe(1);
  });

  it("does not lock the Rx for a prepaid placement (its capture does)", async () => {
    process.env.ONLINE_PAYMENTS_PREVIEW = "1";
    try {
      const { resetEnvForTests } = await import("@/server/env");
      resetEnvForTests();
      const s = await seedShopper();
      const res = await placeOrder({
        user: s.user,
        input: await placeInput(s, { method: "prepaid" }),
        now: clock.now(),
      });
      expect(res.ok && res.order.status).toBe("pending_payment");
      expect((await rxDoc(s.rx._id)).lockRev).toBeUndefined();
    } finally {
      delete process.env.ONLINE_PAYMENTS_PREVIEW;
      (await import("@/server/env")).resetEnvForTests();
    }
  });
});
