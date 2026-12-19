import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as payAgain } from "@/app/api/orders/[number]/pay/route";
import { POST as verify } from "@/app/api/payments/verify/route";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { CARTS_COLLECTION, readCart } from "@/server/cart/carts";
import { addToCart } from "@/server/cart/service";
import { CATEGORIES_COLLECTION, PRODUCTS_COLLECTION } from "@/server/catalogue/collections";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { getDeps, resetDepsForTests, setDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import { applyTransition, ORDERS_COLLECTION, type OrderDoc } from "@/server/orders/orders";
import { capturePayment } from "@/server/orders/payment";
import { placeOrder } from "@/server/orders/place";
import { executeRefund, REFUND_CLAIM_MS } from "@/server/orders/refunds";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import {
  createFakePayments,
  FAKE_GATEWAY_COLLECTION,
  simulateFakePayment,
} from "@/server/providers/fake-payments";
import { GatewayError, type PaymentGateway } from "@/server/providers/types";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { jsonReq } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { fillCart, placeInput, seedShopper, type Shopper } from "../helpers/orders";
import { signedIn } from "../helpers/session";

/** capturePayment and `POST /api/payments/verify` (Task O10; Review Focus 2 and 3). */
const AUDIT = "audit_logs";
let clock: ReturnType<typeof installClock>;
let s: Shopper;
let fake: PaymentGateway;
let refunds: number;
let logs: ReturnType<typeof vi.spyOn>[];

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
  refunds = 0;
  install();
  logs = (["log", "info", "warn", "error"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );
  await clearCollections(
    ...[PRODUCTS_COLLECTION, CATEGORIES_COLLECTION, CARTS_COLLECTION, ORDERS_COLLECTION],
    ...[PRESCRIPTIONS_COLLECTION, USERS_COLLECTION, SESSIONS_COLLECTION, RATE_LIMITS_COLLECTION],
    ...[AUDIT, FAKE_GATEWAY_COLLECTION],
  );
  s = await seedShopper();
});

/** The fake gateway, with its refunds counted and `fetchPayment` optionally replaced. */
function install(fetchPayment = fake.fetchPayment.bind(fake)): void {
  setDepsForTests({
    payments: {
      ...fake,
      fetchPayment,
      verifyPaymentSignature: fake.verifyPaymentSignature.bind(fake),
      refund: (i) => {
        refunds += 1;
        return fake.refund(i);
      },
    },
  });
}

/** A prepaid `pending_payment` order placed through `placeOrder`, with its gateway order. */
async function prepaidOrder(newCartRev = false): Promise<OrderDoc> {
  // A second unpaid order of one cart revision supersedes the first (O21), so a test that needs
  // two live orders edits the cart between them.
  if (newCartRev) await addToCart(s.user._id, "sacuwin-100", 1, clock.now());
  const input = await placeInput(s, { method: "prepaid" });
  const placed = await placeOrder({ user: s.user, input, now: clock.now() });
  if (!placed.ok || placed.order.payment.gatewayOrderId === null) throw new Error("not placed");
  return placed.order;
}
const pay = (
  o: OrderDoc,
  outcome: "captured" | "failed" | "authorized" = "captured",
  amountPaise?: number,
) => simulateFakePayment({ gatewayOrderId: o.payment.gatewayOrderId!, outcome, amountPaise });
const reread = async (o: OrderDoc) =>
  (await (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION).findOne({ _id: o._id }))!;
const audits = async (action: string) =>
  (await getDb()).collection(AUDIT).find({ action }).toArray();
const capture = (
  order: OrderDoc,
  paymentId: string,
  source: "checkout" | "webhook" | "reconcile" = "checkout",
) => capturePayment({ order, paymentId, source, now: clock.now() });

const cancel = (order: OrderDoc) =>
  applyTransition({
    order,
    event: { type: "cancel", reason: "payment_not_completed" },
    by: "system",
    actor: { type: "system" },
    now: clock.now(),
  });
async function cancelledOrder(): Promise<OrderDoc> {
  const order = await prepaidOrder();
  if (!(await cancel(order)).ok) throw new Error("not cancelled");
  return order;
}

describe("capturePayment", () => {
  it("places a pending order once: paid, one history entry, one payment.paid row, the cart cleared", async () => {
    const order = await prepaidOrder();
    const { paymentId } = await pay(order);
    clock.advance(60_000);
    expect(await capture(order, paymentId)).toBe("placed");
    const after = await reread(order);
    expect(after).toMatchObject({
      status: "placed",
      payment: { status: "paid", paymentId, paidAt: clock.now() },
    });
    expect(after.statusHistory).toHaveLength(1);
    expect(await audits("payment.paid")).toMatchObject([
      { actor: { type: "system" }, meta: { source: "checkout", amountPaise: 170800 } },
    ]);
    expect(await readCart(s.user._id)).toMatchObject({ lines: [] });
  });

  it("keeps a cart edited after placement (its rev moved), and still places the order", async () => {
    const order = await prepaidOrder();
    await addToCart(s.user._id, "sacuwin-100", 1, clock.now());
    const { paymentId } = await pay(order);
    expect(await capture(order, paymentId)).toBe("placed");
    expect((await reread(order)).status).toBe("placed");
    expect((await readCart(s.user._id))?.lines).toEqual([{ slug: "sacuwin-100", qty: 3 }]);
  });

  it("Review Focus 2: checkout, webhook and reconcile in parallel give one placed and two already", async () => {
    const order = await prepaidOrder();
    const { paymentId } = await pay(order);
    const outcomes = await Promise.all(
      (["checkout", "webhook", "reconcile"] as const).map((src) => capture(order, paymentId, src)),
    );
    expect(outcomes.sort()).toEqual(["already", "already", "placed"]);
    const after = await reread(order);
    expect(after.statusHistory.filter((h) => h.to === "placed")).toHaveLength(1);
    expect(await audits("payment.paid")).toHaveLength(1);
    expect(await audits("order.status")).toHaveLength(1);
  });

  it("answers already to a repeat, writing nothing", async () => {
    const order = await prepaidOrder();
    const { paymentId } = await pay(order);
    await capture(order, paymentId);
    const rev = (await reread(order)).rev;
    expect(await capture(await reread(order), paymentId, "webhook")).toBe("already");
    expect((await reread(order)).rev).toBe(rev);
    expect(await audits("payment.paid")).toHaveLength(1);
  });

  it("Review Focus 3: a payment on a cancelled order is refunded once, and a second capture is already", async () => {
    const order = await prepaidOrder();
    const cancelled = await applyTransition({
      order,
      event: { type: "cancel", reason: "payment_not_completed" },
      by: "system",
      actor: { type: "system" },
      now: clock.now(),
    });
    expect(cancelled.ok).toBe(true);
    const { paymentId } = await pay(order);
    expect(await capture(order, paymentId, "webhook")).toBe("refunding");
    const after = await reread(order);
    expect(after.status).toBe("cancelled");
    expect(after.payment).toMatchObject({ paymentId });
    expect(after.payment.status).toBe("refunded");
    expect(refunds).toBe(1);
    expect(await audits("refund.processed")).toHaveLength(1);
    expect(await audits("payment.paid")).toMatchObject([
      { meta: { source: "webhook", amountPaise: 170800, late: true } },
    ]);
    expect(await capture(after, paymentId, "reconcile")).toBe("already");
    expect(await capture(order, paymentId, "checkout")).toBe("already");
    expect(refunds).toBe(1);
    expect(await audits("refund.requested")).toHaveLength(1);
  });

  it("Review Focus 3: two parallel reports of a late payment refund it once", async () => {
    const order = await cancelledOrder();
    const { paymentId } = await pay(order);
    const outcomes = await Promise.all([capture(order, paymentId), capture(order, paymentId)]);
    expect(outcomes.sort()).toEqual(["already", "refunding"]);
    expect(refunds).toBe(1);
    expect(await audits("payment.paid")).toHaveLength(1);
    expect((await reread(order)).payment.status).toBe("refunded");
  });

  it("Review Focus 3: a cancel racing a capture leaves either a paid order or a refunded one", async () => {
    for (let n = 0; n < 4; n++) {
      const order = await prepaidOrder();
      const { paymentId } = await pay(order);
      await Promise.all([cancel(order), capture(order, paymentId)]);
      const after = await reread(order);
      if (after.status === "cancelled") {
        expect(after.payment).toMatchObject({ paymentId, status: "refunded" });
      } else {
        expect(after).toMatchObject({ status: "placed", payment: { paymentId, status: "paid" } });
      }
      await fillCart(s.user._id, [["sacuwin-100", 2]]);
    }
    const orders = await (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION).find().toArray();
    expect(refunds).toBe(orders.filter((o) => o.status === "cancelled").length);
  });

  it("never refunds a mismatched late payment: mismatch, left for staff", async () => {
    const order = await cancelledOrder();
    const { paymentId } = await pay(order, "captured", 170700);
    expect(await capture(order, paymentId)).toBe("mismatch");
    expect((await reread(order)).payment).toMatchObject({ paymentId: null, status: "pending" });
    expect(refunds).toBe(0);
  });

  it("answers refunding when executeRefund throws after the late payment is recorded", async () => {
    const order = await cancelledOrder();
    const { paymentId } = await pay(order);
    setDepsForTests({
      payments: {
        ...getDeps().payments,
        refund: async () => {
          throw new TypeError("boom");
        },
      },
    });
    expect(await capture(order, paymentId)).toBe("refunding");
    expect((await reread(order)).payment).toMatchObject({ paymentId, status: "refund_pending" });
    // The refund is still made, once: a repeat report changes nothing, and once the lease
    // `executeRefund` took has expired, the next attempt (the cron's) refunds.
    expect(await capture(order, paymentId, "webhook")).toBe("already");
    install();
    clock.advance(REFUND_CLAIM_MS);
    expect(await executeRefund(order._id, clock.now())).toBe("processed");
    expect(await capture(order, paymentId, "reconcile")).toBe("already");
    expect(refunds).toBe(1);
    expect((await reread(order)).payment.status).toBe("refunded");
  });

  it("leaves a second captured payment on a placed order for staff: mismatch (state), not applied", async () => {
    const order = await prepaidOrder();
    const first = await pay(order);
    expect(await capture(order, first.paymentId)).toBe("placed");
    const second = await pay(order);
    expect(await capture(order, second.paymentId, "webhook")).toBe("mismatch");
    expect((await reread(order)).payment.paymentId).toBe(first.paymentId);
    expect(await audits("payment.mismatch")).toMatchObject([
      { meta: { paymentId: second.paymentId, reason: "state" } },
    ]);
    expect(await audits("payment.paid")).toHaveLength(1);
  });

  it("leaves the order for a failed or an authorized payment: not_captured, nothing written", async () => {
    const order = await prepaidOrder();
    for (const outcome of ["failed", "authorized"] as const) {
      const { paymentId } = await pay(order, outcome);
      expect(await capture(order, paymentId), outcome).toBe("not_captured");
    }
    expect(await reread(order)).toMatchObject({ status: "pending_payment", rev: order.rev });
    expect(await audits("payment.paid")).toHaveLength(0);
    expect(await audits("payment.mismatch")).toHaveLength(0);
  });

  it("does not apply an amount 100 paise short: mismatch, one payment.mismatch row, the order unchanged", async () => {
    const order = await prepaidOrder();
    const { paymentId } = await pay(order, "captured", 170700);
    expect(await capture(order, paymentId, "webhook")).toBe("mismatch");
    expect(await reread(order)).toMatchObject({ status: "pending_payment", rev: order.rev });
    expect(await audits("payment.mismatch")).toMatchObject([
      {
        actor: { type: "system" },
        target: { type: "order", id: order._id.toHexString() },
        meta: { source: "webhook", amountPaise: 170700, expectedPaise: 170800 },
      },
    ]);
    expect(await readCart(s.user._id)).toMatchObject({ lines: [{ slug: "sacuwin-100", qty: 2 }] });
  });

  it("records one payment.mismatch row per payment, naming it, however often it is reported", async () => {
    const order = await prepaidOrder();
    const { paymentId } = await pay(order, "captured", 170700);
    const sources = ["checkout", "webhook", "reconcile", "checkout"] as const;
    const outcomes = await Promise.all(sources.map((src) => capture(order, paymentId, src)));
    expect(outcomes).toEqual(["mismatch", "mismatch", "mismatch", "mismatch"]);
    expect(await capture(order, paymentId, "webhook")).toBe("mismatch");
    const rows = await audits("payment.mismatch");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.meta).toMatchObject({ paymentId, reason: "amount" });
  });

  it("does not apply a partly refunded payment, or one made against another gateway order", async () => {
    const order = await prepaidOrder();
    const { paymentId } = await pay(order);
    install(async (id) => ({ ...(await fake.fetchPayment(id)), amountRefundedPaise: 100 }));
    expect(await capture(order, paymentId)).toBe("mismatch");
    install();
    const other = await prepaidOrder(true);
    const foreign = await pay(other);
    expect(await capture(order, foreign.paymentId)).toBe("mismatch");
    expect(await reread(order)).toMatchObject({ status: "pending_payment", rev: order.rev });
    expect(await audits("payment.mismatch")).toHaveLength(2);
  });
});

const verifyReq = (b: unknown, opts: { cookie?: string | null; origin?: string | null } = {}) =>
  verify(
    jsonReq("POST", "/api/payments/verify", b, {
      cookie: opts.cookie === null ? undefined : (opts.cookie ?? s.cookie),
      ...(opts.origin === undefined ? {} : { origin: opts.origin }),
    }),
  );
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reads arbitrary response JSON
const json = async (res: Response) => (await res.json()) as Record<string, any>;
async function paidBody(
  order: OrderDoc,
  outcome?: "captured" | "failed" | "authorized",
  amountPaise?: number,
) {
  const { paymentId, signature } = await pay(order, outcome, amountPaise);
  return {
    number: order.number,
    gatewayOrderId: order.payment.gatewayOrderId!,
    paymentId,
    signature,
  };
}
const flip = (sig: string) => (sig[0] === "a" ? "b" : "a") + sig.slice(1);

describe("POST /api/payments/verify", () => {
  it("verifies the checkout callback: 200 with the placed order, the cart cleared, the cookie slid", async () => {
    const order = await prepaidOrder();
    const b = await paidBody(order);
    clock.advance(2 * 60_000);
    const res = await verifyReq(b);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("set-cookie")).toMatch(/^__Host-aarv_sid=/);
    expect((await json(res)).order).toMatchObject({
      number: order.number,
      status: "placed",
      payment: { method: "prepaid", status: "paid" },
      canPay: false,
    });
    expect(await readCart(s.user._id)).toMatchObject({ lines: [] });
    const logged = logs.flatMap((l) => l.mock.calls.flat().map(String)).join(" ");
    expect(logged).not.toContain(b.signature);
  });

  it("answers a double verify 200 both times, applying the payment once", async () => {
    const order = await prepaidOrder();
    const b = await paidBody(order);
    expect((await verifyReq(b)).status).toBe(200);
    const again = await verifyReq(b);
    expect(again.status).toBe(200);
    expect((await json(again)).order.status).toBe("placed");
    expect((await reread(order)).statusHistory).toHaveLength(1);
    expect(await audits("payment.paid")).toHaveLength(1);
  });

  it("refuses a flipped signature or another gateway order id with 400 bad_signature, writing nothing", async () => {
    const order = await prepaidOrder();
    const b = await paidBody(order);
    const other = await prepaidOrder(true);
    for (const bad of [
      { ...b, signature: flip(b.signature) },
      { ...b, gatewayOrderId: other.payment.gatewayOrderId! },
    ]) {
      clock.advance(2 * 60_000); // the session slides, so the 400 must carry the cookie
      const res = await verifyReq(bad);
      expect(res.status).toBe(400);
      expect(await json(res)).toEqual({ error: "bad_signature" });
      expect(res.headers.get("set-cookie")).toMatch(/^__Host-aarv_sid=/);
    }
    expect(await reread(order)).toMatchObject({ status: "pending_payment", rev: order.rev });
  });

  it("answers 404 for another user's order number, writing nothing", async () => {
    const order = await prepaidOrder();
    const b = await paidBody(order);
    const stranger = await signedIn();
    const res = await verifyReq(b, { cookie: stranger.cookie });
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: "not_found" });
    expect(await reread(order)).toMatchObject({ status: "pending_payment", rev: order.rev });
  });

  it("answers 409 payment_mismatch for a valid signature on a short amount, and payment_not_captured for authorized", async () => {
    const order = await prepaidOrder();
    const short = await verifyReq(await paidBody(order, "captured", 170700));
    expect(short.status).toBe(409);
    expect(await json(short)).toEqual({ error: "payment_mismatch" });
    const authorized = await verifyReq(await paidBody(order, "authorized"));
    expect(authorized.status).toBe(409);
    expect(await json(authorized)).toEqual({ error: "payment_not_captured" });
    expect(await reread(order)).toMatchObject({ status: "pending_payment", rev: order.rev });
  });

  it("answers 503 gateway_unavailable with Retry-After when the payment cannot be fetched", async () => {
    const order = await prepaidOrder();
    const b = await paidBody(order);
    install(async () => {
      throw new GatewayError("unavailable");
    });
    const res = await verifyReq(b);
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("5");
    expect((await reread(order)).status).toBe("pending_payment");
  });

  it("answers 409 online_payments_disabled, with no Retry-After and nothing written, when the gateway is switched off", async () => {
    const order = await prepaidOrder();
    const b = await paidBody(order);
    install(async () => {
      throw new GatewayError("payments_disabled");
    });
    const res = await verifyReq(b);
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: "online_payments_disabled" });
    expect(res.headers.get("retry-after")).toBeNull();
    expect(await reread(order)).toMatchObject({ status: "pending_payment", rev: order.rev });
    expect((await readCart(s.user._id))?.lines).toEqual([{ slug: "sacuwin-100", qty: 2 }]);
    for (const action of ["payment.paid", "payment.mismatch", "order.status"]) {
      expect(await audits(action), action).toHaveLength(0);
    }
  });

  it("answers 401 without a session, 403 without an Origin and 400 for a malformed body", async () => {
    const order = await prepaidOrder();
    const b = await paidBody(order);
    expect((await verifyReq(b, { cookie: null })).status).toBe(401);
    expect((await verifyReq(b, { origin: null })).status).toBe(403);
    for (const bad of [
      { ...b, signature: b.signature.toUpperCase() },
      { ...b, number: "AAR-1" },
      { ...b, paymentId: "pay/../x" },
      { ...b, amountPaise: 170800 },
    ]) {
      expect((await verifyReq(bad)).status, JSON.stringify(Object.keys(bad))).toBe(400);
    }
    expect((await reread(order)).status).toBe("pending_payment");
    expect(getDeps().payments.kind).toBe("fake");
  });
});

const payReq = (number: string, opts: { cookie?: string | null; origin?: string | null } = {}) =>
  payAgain(
    jsonReq("POST", `/api/orders/${number}/pay`, undefined, {
      cookie: opts.cookie === null ? undefined : (opts.cookie ?? s.cookie),
      ...(opts.origin === undefined ? {} : { origin: opts.origin }),
    }),
    { params: Promise.resolve({ number }) },
  );

describe("POST /api/orders/[number]/pay", () => {
  it("hands off the order's stored gateway order again, creating none, the cookie slid", async () => {
    const order = await prepaidOrder();
    const create = vi.spyOn(getDeps().payments, "createOrder");
    clock.advance(2 * 60_000);
    const res = await payReq(order.number);
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(/^__Host-aarv_sid=/);
    expect(await json(res)).toEqual({
      gatewayOrderId: order.payment.gatewayOrderId,
      amountPaise: 170800,
      keyId: "fake",
      number: order.number,
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("creates the gateway order from a fresh read when placement could not", async () => {
    const order = await prepaidOrder();
    await (
      await getDb()
    )
      .collection(ORDERS_COLLECTION)
      .updateOne({ _id: order._id }, { $set: { "payment.gatewayOrderId": null } });
    const res = await payReq(order.number);
    expect(res.status).toBe(200);
    const { gatewayOrderId } = await json(res);
    expect(gatewayOrderId).toMatch(/^order_fake_/);
    expect((await reread(order)).payment.gatewayOrderId).toBe(gatewayOrderId);
  });

  it("answers 404 for another user's order or a malformed number", async () => {
    const order = await prepaidOrder();
    const stranger = await signedIn();
    for (const res of [
      await payReq(order.number, { cookie: stranger.cookie }),
      await payReq("AAR-1"),
    ]) {
      expect(res.status).toBe(404);
      expect(await json(res)).toEqual({ error: "not_found" });
    }
  });

  it("answers 409 not_payable once the order's prescription is rejected, whatever its gateway order", async () => {
    for (const linked of [false, true]) {
      const order = await prepaidOrder(linked);
      await (
        await getDb()
      )
        .collection("prescriptions")
        .updateOne({ _id: order.rxId! }, { $set: { status: "rejected" } });
      const res = await payReq(order.number);
      expect(res.status).toBe(409);
      expect(await json(res)).toEqual({ error: "not_payable" });
      await (
        await getDb()
      )
        .collection("prescriptions")
        .updateOne({ _id: order.rxId! }, { $set: { status: "approved" } });
    }
  });

  it("answers 409 not_payable for a paid order, a COD order and while online payments are off", async () => {
    const pending = await prepaidOrder();
    const order = await prepaidOrder(true);
    await addToCart(s.user._id, "sacuwin-100", 1, clock.now());
    const cod = await placeOrder({ user: s.user, input: await placeInput(s), now: clock.now() });
    if (!cod.ok) throw new Error("cod not placed");
    const { paymentId } = await pay(order);
    expect(await capture(order, paymentId)).toBe("placed");
    for (const n of [order.number, cod.order.number]) {
      const res = await payReq(n);
      expect(res.status, n).toBe(409);
      expect(await json(res)).toEqual({ error: "not_payable" });
    }
    delete process.env.ONLINE_PAYMENTS_PREVIEW;
    resetEnvForTests();
    const off = await payReq(pending.number);
    expect(off.status).toBe(409);
    expect(await json(off)).toEqual({ error: "not_payable" });
  });

  it("answers 503 gateway_unavailable with Retry-After when the gateway order cannot be created", async () => {
    const order = await prepaidOrder();
    await (
      await getDb()
    )
      .collection(ORDERS_COLLECTION)
      .updateOne({ _id: order._id }, { $set: { "payment.gatewayOrderId": null } });
    vi.spyOn(getDeps().payments, "createOrder").mockRejectedValue(new GatewayError("unavailable"));
    const res = await payReq(order.number);
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("5");
  });

  it("answers 401 without a session and 403 without an Origin", async () => {
    const order = await prepaidOrder();
    expect((await payReq(order.number, { cookie: null })).status).toBe(401);
    expect((await payReq(order.number, { origin: null })).status).toBe(403);
  });
});
