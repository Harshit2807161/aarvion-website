import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AuditEntry } from "@/server/audit";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests } from "@/server/deps";
import {
  applyTransition,
  ORDERS_COLLECTION,
  type OrderDoc,
  type OrderStoreEvent,
} from "@/server/orders/orders";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder } from "../helpers/orders";

/** applyTransition's event payloads: typed, parsed, and built into the write by the store. */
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
const auditCount = async () => (await getDb()).collection(AUDIT).countDocuments();

function apply(order: OrderDoc, event: OrderStoreEvent, by: "staff" | "system" | "customer") {
  const actor =
    by === "staff"
      ? STAFF
      : by === "system"
        ? SYSTEM
        : ({ type: "user", userId: order.userId, role: "customer" } as const);
  return applyTransition({ order, event, by, actor, now: clock.now() });
}

const PENDING_PREPAID: OrderDoc["payment"] = {
  method: "prepaid",
  status: "pending",
  gatewayOrderId: "order_test_9",
  paymentId: null,
  paidAt: null,
  codCollectedAt: null,
  refund: null,
};

describe("event payloads", () => {
  it("payment_captured marks the order paid itself, from a typed payload", async () => {
    const order = await seedOrder({ status: "pending_payment", payment: PENDING_PREPAID });
    const paidAt = clock.now();
    const res = await apply(
      order,
      { type: "payment_captured", paymentId: "pay_test_9", paidAt },
      "system",
    );
    if (!res.ok) throw new Error(res.error);
    expect(res.order).toMatchObject({
      status: "placed",
      payment: { status: "paid", paymentId: "pay_test_9", paidAt },
    });
  });

  it("throws on a missing, extra or malformed field, before any write", async () => {
    const order = await seedOrder({ status: "pending_payment", payment: PENDING_PREPAID });
    const bad: unknown[] = [
      { type: "payment_captured", paidAt: clock.now() },
      { type: "payment_captured", paymentId: "pay_x", paidAt: clock.now(), status: "refunded" },
      { type: "payment_captured", paymentId: "not a payment id", paidAt: clock.now() },
      { type: "payment_captured", paymentId: "pay_x", paidAt: "2026-11-29" },
      { type: "ship", courier: "Delhivery" },
      { type: "ship", awb: "A1", courier: "D", trackingUrl: "http://track.example/1" },
      { type: "cancel", reason: "free text" },
      { type: "cancel", reason: "other", note: "bad\u0000note" },
      { type: "confirm", by: "customer" },
      { type: "teleport" },
    ];
    for (const event of bad) {
      await expect(apply(order, event as OrderStoreEvent, "system")).rejects.toThrow();
    }
    expect(await reread(order)).toEqual(order);
    expect(await auditCount()).toBe(0);
  });

  it("ship stores the AWB the guard checked, with no tracking link by default", async () => {
    const order = await seedOrder({ status: "packed" });
    const res = await apply(
      order,
      { type: "ship", awb: " AWB123 ", courier: "Delhivery" },
      "staff",
    );
    if (!res.ok) throw new Error(res.error);
    expect(res.order.shipment).toEqual({ courier: "Delhivery", awb: "AWB123", trackingUrl: null });
  });

  it("deliver takes codCollectedAt on a COD order only", async () => {
    const cod = await seedOrder({ status: "shipped" });
    const at = clock.now();
    const res = await apply(cod, { type: "deliver", codCollectedAt: at }, "staff");
    if (!res.ok) throw new Error(res.error);
    // Only a captured payment sets payment.status: a collected COD order keeps "pending".
    expect(res.order.payment).toMatchObject({ codCollectedAt: at, status: "pending" });

    const prepaid = await seedOrder({
      status: "shipped",
      payment: { ...PENDING_PREPAID, status: "paid", paymentId: "pay_1", paidAt: at },
    });
    await expect(apply(prepaid, { type: "deliver", codCollectedAt: at }, "staff")).rejects.toThrow(
      /COD order only/,
    );
    expect(await reread(prepaid)).toEqual(prepaid);
  });

  it("cancel records the authorised actor, the reason code and the note", async () => {
    const order = await seedOrder();
    const res = await apply(
      order,
      { type: "cancel", reason: "prescription_not_approved", note: null },
      "system",
    );
    if (!res.ok) throw new Error(res.error);
    expect(res.order.cancel).toEqual({
      reason: "prescription_not_approved",
      note: null,
      by: "system",
    });

    const mine = await seedOrder();
    const own = await apply(
      mine,
      { type: "cancel", reason: "other", note: "Wrong pack" },
      "customer",
    );
    if (!own.ok) throw new Error(own.error);
    expect(own.order.cancel).toEqual({ reason: "other", note: "Wrong pack", by: "customer" });
    // The note stays on the order: never in history or the audit row.
    expect(JSON.stringify(own.order.statusHistory)).not.toContain("Wrong pack");
    const rows = await (await getDb()).collection(AUDIT).find().toArray();
    expect(JSON.stringify(rows)).not.toContain("Wrong pack");
  });
});
