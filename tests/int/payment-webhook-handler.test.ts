import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditEntry } from "@/server/audit";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { CARTS_COLLECTION } from "@/server/cart/carts";
import { CATEGORIES_COLLECTION, PRODUCTS_COLLECTION } from "@/server/catalogue/collections";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import { applyTransition, ORDERS_COLLECTION, type OrderDoc } from "@/server/orders/orders";
import { placeOrder } from "@/server/orders/place";
import { executeRefund } from "@/server/orders/refunds";
import { handleRazorpayEvent, MalformedEventError } from "@/server/payments/webhook";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import {
  createFakePayments,
  FAKE_GATEWAY_COLLECTION,
  simulateFakePayment,
} from "@/server/providers/fake-payments";
import { GatewayError, type PaymentGateway } from "@/server/providers/types";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { placeInput, seedShopper, type Shopper } from "../helpers/orders";

/** handleRazorpayEvent (Task O12): each verified event's ids reach the right payment path. */
const AUDIT = "audit_logs";
let clock: ReturnType<typeof installClock>;
let s: Shopper;
let fake: PaymentGateway;
let fetches: number;

beforeAll(async () => {
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  delete process.env.ONLINE_PAYMENTS_PREVIEW;
  resetEnvForTests();
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  process.env.ONLINE_PAYMENTS_PREVIEW = "1";
  resetEnvForTests();
  resetDepsForTests();
  vi.restoreAllMocks();
  clock = installClock("2026-11-30T06:00:00Z");
  fake = createFakePayments();
  fetches = 0;
  install();
  for (const m of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, m).mockImplementation(() => {});
  }
  await clearCollections(
    ...[PRODUCTS_COLLECTION, CATEGORIES_COLLECTION, CARTS_COLLECTION, ORDERS_COLLECTION],
    ...[PRESCRIPTIONS_COLLECTION, USERS_COLLECTION, SESSIONS_COLLECTION, RATE_LIMITS_COLLECTION],
    ...[AUDIT, FAKE_GATEWAY_COLLECTION],
  );
  s = await seedShopper();
});

/** The fake gateway, its payment fetches counted, every refund answered `pending`. */
function install(fetchPayment = fake.fetchPayment.bind(fake)): void {
  setDepsForTests({
    payments: {
      ...fake,
      fetchPayment: (id) => {
        fetches += 1;
        return fetchPayment(id);
      },
      refund: async (i) => ({ ...(await fake.refund(i)), status: "pending" }),
    },
  });
}

async function prepaidOrder(): Promise<OrderDoc> {
  const input = await placeInput(s, { method: "prepaid" });
  const placed = await placeOrder({ user: s.user, input, now: clock.now() });
  if (!placed.ok || placed.order.payment.gatewayOrderId === null) throw new Error("not placed");
  return placed.order;
}
const pay = async (o: OrderDoc, outcome: "captured" | "failed" = "captured") =>
  (await simulateFakePayment({ gatewayOrderId: o.payment.gatewayOrderId!, outcome })).paymentId;
const reread = async (o: OrderDoc) =>
  (await (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION).findOne({ _id: o._id }))!;
const audits = async (action: AuditEntry["action"]) =>
  (await getDb()).collection<AuditEntry>(AUDIT).find({ action }).toArray();

/** Razorpay's payment event shape; `amount` is deliberately wrong: the body is never trusted. */
const paymentEvent = (event: string, paymentId: string, orderId: string | null) => ({
  entity: "event",
  event,
  payload: {
    payment: { entity: { id: paymentId, order_id: orderId, amount: 1, status: "captured" } },
  },
});
const refundEvent = (event: string, refundId: string, paymentId: string) => ({
  entity: "event",
  event,
  payload: { refund: { entity: { id: refundId, payment_id: paymentId, amount: 1 } } },
});
const handle = (payload: unknown) => handleRazorpayEvent(payload, clock.now());

/** A cancelled prepaid order whose payment was captured, with its refund requested (pending). */
async function requestedRefund(): Promise<{
  order: OrderDoc;
  paymentId: string;
  refundId: string;
}> {
  const order = await prepaidOrder();
  const paymentId = await pay(order);
  await handle(paymentEvent("payment.captured", paymentId, order.payment.gatewayOrderId));
  const res = await applyTransition({
    order: await reread(order),
    event: { type: "cancel", reason: "ordered_by_mistake" },
    by: "customer",
    actor: { type: "system" },
    now: clock.now(),
  });
  if (!res.ok) throw new Error("not cancelled");
  expect(await executeRefund(order._id, clock.now())).toBe("requested");
  const refundId = (await reread(order)).payment.refund!.id!;
  return { order, paymentId, refundId };
}

describe("handleRazorpayEvent: payments", () => {
  it.each(["payment.captured", "order.paid"])(
    "%s places the order from a fresh fetch, not the body's amount",
    async (event) => {
      const order = await prepaidOrder();
      const paymentId = await pay(order);
      await handle(paymentEvent(event, paymentId, order.payment.gatewayOrderId));
      const after = await reread(order);
      expect(after).toMatchObject({ status: "placed", payment: { status: "paid", paymentId } });
      expect(fetches).toBe(1);
      expect(await audits("payment.paid")).toMatchObject([
        { meta: { source: "webhook", amountPaise: order.totals.payablePaise } },
      ]);
    },
  );

  it("applies payment.captured and order.paid for one payment once", async () => {
    const order = await prepaidOrder();
    const paymentId = await pay(order);
    const gw = order.payment.gatewayOrderId;
    await Promise.all([
      handle(paymentEvent("payment.captured", paymentId, gw)),
      handle(paymentEvent("order.paid", paymentId, gw)),
    ]);
    await handle(paymentEvent("order.paid", paymentId, gw));
    const after = await reread(order);
    expect(after.status).toBe("placed");
    expect(after.statusHistory).toHaveLength(1);
    expect(await audits("payment.paid")).toHaveLength(1);
  });

  it("ignores a payment of a gateway order that is not ours, or of none", async () => {
    await handle(paymentEvent("payment.captured", "pay_unknown1", "order_unknown1"));
    await handle(paymentEvent("payment.captured", "pay_unknown2", null));
    expect(fetches).toBe(0);
    expect(await (await getDb()).collection(AUDIT).countDocuments()).toBe(0);
  });

  it("rethrows an unreachable gateway, so the delivery is retried", async () => {
    const order = await prepaidOrder();
    const paymentId = await pay(order);
    install(() => Promise.reject(new GatewayError("unavailable")));
    await expect(
      handle(paymentEvent("payment.captured", paymentId, order.payment.gatewayOrderId)),
    ).rejects.toThrow(GatewayError);
    expect((await reread(order)).status).toBe("pending_payment");
  });

  it("records payment.failed as one audit row and leaves the order alone", async () => {
    const order = await prepaidOrder();
    const paymentId = await pay(order, "failed");
    const ev = paymentEvent("payment.failed", paymentId, order.payment.gatewayOrderId);
    await handle(ev);
    await handle(ev);
    expect(await audits("payment.failed")).toMatchObject([
      {
        actor: { type: "system" },
        target: { type: "order", id: order._id.toHexString() },
        meta: { paymentId },
      },
    ]);
    const after = await reread(order);
    expect(after.status).toBe("pending_payment");
    expect(after.rev).toBe(order.rev);
    expect(fetches).toBe(0);
  });

  it("rejects an event whose ids do not match the gateway's patterns as malformed", async () => {
    const order = await prepaidOrder();
    const gw = order.payment.gatewayOrderId;
    for (const bad of [
      paymentEvent("payment.captured", "pay_$ne", gw),
      paymentEvent("payment.captured", "x", gw),
      paymentEvent("order.paid", "pay_ok", "order_{}"),
      refundEvent("refund.processed", "rfnd_ok", "pay_" + "a".repeat(61)),
      { event: "payment.captured", payload: {} },
    ]) {
      const err = await handle(bad).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(MalformedEventError);
      // The error carries no body text: only its name and a fixed message.
      expect((err as Error).name).toBe("MalformedEventError");
      expect((err as Error).message).toBe("malformed webhook event");
    }
    expect(fetches).toBe(0);
    expect((await reread(order)).status).toBe("pending_payment");
  });
});

describe("handleRazorpayEvent: refunds", () => {
  it("refund.processed marks the order refunded once", async () => {
    const { order, paymentId, refundId } = await requestedRefund();
    const ev = refundEvent("refund.processed", refundId, paymentId);
    await handle(ev);
    await handle(ev);
    const after = await reread(order);
    expect(after.payment.status).toBe("refunded");
    expect(after.payment.refund).toMatchObject({ id: refundId, processedAt: clock.now() });
    expect(await audits("refund.processed")).toHaveLength(1);
  });

  it("refund.failed releases the refund, so the cron asks again", async () => {
    const { order, paymentId, refundId } = await requestedRefund();
    await handle(refundEvent("refund.failed", refundId, paymentId));
    const after = await reread(order);
    expect(after.payment.status).toBe("refund_pending");
    expect(after.payment.refund).toMatchObject({ id: null, claimUntil: null });
    expect(await audits("refund.failed")).toHaveLength(1);
  });

  it("treats a refund that is not the order's pending one as not recorded yet", async () => {
    const { order, paymentId } = await requestedRefund();
    const before = await reread(order);
    await handle(refundEvent("refund.processed", "rfnd_unknown", paymentId));
    await handle(refundEvent("refund.failed", "rfnd_unknown", "pay_unknown"));
    expect(await reread(order)).toEqual(before);
    expect(await audits("refund.processed")).toHaveLength(0);
  });
});

describe("handleRazorpayEvent: other events", () => {
  it.each([
    { event: "payout.processed", payload: { payout: { entity: { id: "pout_1" } } } },
    { event: "payment.authorized", payload: { payment: { entity: { id: "pay_1" } } } },
    { event: 42 },
    null,
    "text",
  ])("ignores %j", async (payload) => {
    await handle(payload);
    expect(fetches).toBe(0);
    expect(await (await getDb()).collection(AUDIT).countDocuments()).toBe(0);
  });
});
