import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditEntry } from "@/server/audit";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import { ORDERS_COLLECTION, type OrderDoc } from "@/server/orders/orders";
import { reconcile, RUN_BUDGET_MS, STEP_BUDGET_MS } from "@/server/orders/reconcile";
import { executeRefund, REFUND_CLAIM_MS } from "@/server/orders/refunds";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import {
  createFakePayments,
  FAKE_GATEWAY_COLLECTION,
  simulateFakePayment,
} from "@/server/providers/fake-payments";
import { GatewayError, type PaymentGateway } from "@/server/providers/types";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder } from "../helpers/orders";

/** The reconcile cron's steps (Task O13), driven by the clock. */
const AUDIT = "audit_logs";
const MIN = 60_000;
let clock: ReturnType<typeof installClock>;
let fake: PaymentGateway;
let calls: { orderPayments: string[]; refunds: string[]; fetchRefunds: string[] };

beforeAll(async () => {
  resetDepsForTests();
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  resetDepsForTests();
  vi.restoreAllMocks();
  for (const m of ["log", "warn", "error"] as const) {
    vi.spyOn(console, m).mockImplementation(() => {});
  }
  clock = installClock("2026-11-30T06:00:00Z");
  await clearCollections(
    ORDERS_COLLECTION,
    PRESCRIPTIONS_COLLECTION,
    AUDIT,
    FAKE_GATEWAY_COLLECTION,
  );
  fake = createFakePayments();
  install();
});

/** The fake gateway with its calls counted; `over` replaces some of its methods. */
function install(over: Partial<PaymentGateway> = {}): void {
  calls = { orderPayments: [], refunds: [], fetchRefunds: [] };
  const g: PaymentGateway = { ...fake, ...over };
  setDepsForTests({
    payments: {
      ...g,
      fetchOrderPayments: (id) => {
        calls.orderPayments.push(id);
        return g.fetchOrderPayments(id);
      },
      refund: (i) => {
        calls.refunds.push(i.paymentId);
        return g.refund(i);
      },
      fetchRefund: (paymentId, refundId) => {
        calls.fetchRefunds.push(refundId);
        return g.fetchRefund(paymentId, refundId);
      },
    },
  });
}

/** A prepaid `pending_payment` order with a fake gateway order, created `ageMin` minutes ago. */
async function pendingOrder(ageMin: number, overrides: Partial<OrderDoc> = {}): Promise<OrderDoc> {
  const createdAt = new Date(clock.now().getTime() - ageMin * MIN);
  const base = await seedOrder({ status: "pending_payment", createdAt, updatedAt: createdAt });
  const { gatewayOrderId } = await fake.createOrder({
    amountPaise: base.totals.payablePaise,
    receipt: base.number,
    notes: {},
  });
  const payment = { ...base.payment, method: "prepaid" as const, gatewayOrderId };
  const order = { ...base, payment, ...overrides };
  await (
    await getDb()
  )
    .collection<OrderDoc>(ORDERS_COLLECTION)
    .replaceOne({ _id: base._id }, order);
  return order;
}
const pay = (o: OrderDoc, outcome: "captured" | "authorized" = "captured", amountPaise?: number) =>
  simulateFakePayment({ gatewayOrderId: o.payment.gatewayOrderId!, outcome, amountPaise });
const reread = async (o: OrderDoc) =>
  (await (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION).findOne({ _id: o._id }))!;
const audits = async (action: AuditEntry["action"]) =>
  (await getDb()).collection<AuditEntry>(AUDIT).find({ action }).toArray();
const run = () => reconcile(clock.now());
/**
 * Seeds `n` independent documents concurrently, results in index order. The 50-per-run cap tests
 * need 51 to 60 orders, and seeding them one await at a time made the setup alone outlast the
 * 30 s test timeout on a loaded machine (each seed is several Mongo round trips).
 */
const many = <T,>(n: number, make: (i: number) => Promise<T>): Promise<T[]> =>
  Promise.all(Array.from({ length: n }, (_, i) => make(i)));
const setOrder = async (o: OrderDoc, set: Record<string, unknown>) =>
  (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION).updateOne({ _id: o._id }, { $set: set });

/** A prepaid order paid through the fake, then cancelled by its customer: its refund is due. */
async function dueRefund(): Promise<OrderDoc> {
  const order = await pendingOrder(30);
  const { paymentId } = await pay(order);
  await setOrder(order, {
    status: "cancelled",
    cancel: { reason: "ordered_by_mistake", note: null, by: "customer" },
    "payment.status": "refund_pending",
    "payment.paymentId": paymentId,
    "payment.paidAt": clock.now(),
    "payment.refund": { id: null, claimUntil: null, requestedAt: null, processedAt: null },
  });
  return reread(order);
}

/** A due refund already requested `ageMin` minutes ago; the fake holds it as `status`. */
async function requestedRefund(
  ageMin: number,
  status: "pending" | "processed" | "failed",
): Promise<OrderDoc> {
  const order = await dueRefund();
  const paymentId = order.payment.paymentId!;
  const amountPaise = order.totals.payablePaise;
  const { refundId } = await fake.refund({ paymentId, amountPaise, receipt: `rf_${order.number}` });
  const fakeDocs = (await getDb()).collection<{ _id: string }>(FAKE_GATEWAY_COLLECTION);
  await fakeDocs.updateOne({ _id: refundId }, { $set: { status } });
  const requestedAt = new Date(clock.now().getTime() - ageMin * MIN);
  await setOrder(order, {
    "payment.refund.id": refundId,
    "payment.refund.requestedAt": requestedAt,
  });
  return reread(order);
}

describe("reconcile, step 1: capture a payment the callback and webhook missed", () => {
  it("places a prepaid order 16 minutes old whose gateway order has a captured payment", async () => {
    const order = await pendingOrder(16);
    const { paymentId } = await pay(order);

    expect(await run()).toMatchObject({ captured: 1 });
    const after = await reread(order);
    expect(after.status).toBe("placed");
    expect(after.payment).toMatchObject({ status: "paid", paymentId });
    expect(after.statusHistory).toEqual([
      { from: "pending_payment", to: "placed", at: clock.now(), by: "system" },
    ]);
    expect((await audits("payment.paid"))[0]!.meta).toMatchObject({ source: "reconcile" });
  });

  it("leaves an order 14 minutes old to the checkout and never asks the gateway", async () => {
    const order = await pendingOrder(14);
    await pay(order);

    expect(await run()).toMatchObject({ captured: 0 });
    expect((await reread(order)).status).toBe("pending_payment");
    expect(calls.orderPayments).toEqual([]);
  });

  it("leaves an order with only an authorised payment pending until its 60 minutes", async () => {
    const order = await pendingOrder(30);
    await pay(order, "authorized");

    expect(await run()).toMatchObject({ captured: 0 });
    expect((await reread(order)).status).toBe("pending_payment");
  });

  it("handles at most 50 orders a run, oldest first", async () => {
    const orders = await many(51, async (i) => {
      const order = await pendingOrder(40 - i * 0.1);
      await pay(order);
      return order;
    });

    expect(await run()).toMatchObject({ captured: 50 });
    expect((await reread(orders[50]!)).status).toBe("pending_payment");
    expect((await reread(orders[0]!)).status).toBe("placed");
    expect(await run()).toMatchObject({ captured: 1 });
    expect((await reread(orders[50]!)).status).toBe("placed");
  });

  it("skips an order whose gateway call fails and still settles the others", async () => {
    const broken = await pendingOrder(20);
    const order = await pendingOrder(19);
    await pay(broken);
    await pay(order);
    install({
      fetchOrderPayments: async (id) => {
        if (id === broken.payment.gatewayOrderId) throw new GatewayError("unavailable");
        return fake.fetchOrderPayments(id);
      },
    });

    expect(await run()).toMatchObject({ captured: 1 });
    expect((await reread(broken)).status).toBe("pending_payment");
    expect((await reread(order)).status).toBe("placed");
    // One JSON line by order id, the error name and its code as separate fields.
    expect(vi.mocked(console.error).mock.calls).toContainEqual([
      JSON.stringify({
        level: "error",
        event: "reconcile check",
        orderId: broken._id.toHexString(),
        err: "GatewayError",
        code: "unavailable",
      }),
    ]);
  });

  it("survives an unexpected error on one order", async () => {
    const broken = await pendingOrder(20);
    const order = await pendingOrder(19);
    await pay(order);
    install({
      fetchOrderPayments: async (id) => {
        if (id === broken.payment.gatewayOrderId) throw new TypeError("boom");
        return fake.fetchOrderPayments(id);
      },
    });

    expect(await run()).toMatchObject({ captured: 1 });
    expect((await reread(order)).status).toBe("placed");
  });
});

describe("reconcile, step 2: cancel an order left unpaid for 60 minutes", () => {
  it("cancels an unpaid order 61 minutes old as the system, reason payment_not_completed", async () => {
    const order = await pendingOrder(61);

    expect(await run()).toMatchObject({ captured: 0, expired: 1 });
    const after = await reread(order);
    expect(after.status).toBe("cancelled");
    expect(after.cancel).toEqual({ reason: "payment_not_completed", note: null, by: "system" });
    expect(after.payment.status).toBe("pending");
    expect(after.statusHistory).toEqual([
      {
        from: "pending_payment",
        to: "cancelled",
        at: clock.now(),
        by: "system",
        reason: "payment_not_completed",
      },
    ]);
    expect(calls.refunds).toEqual([]);
  });

  it("leaves an unpaid order 59 minutes old pending (step 1 only records its check)", async () => {
    const order = await pendingOrder(59);
    expect(await run()).toMatchObject({ expired: 0 });
    const after = await reread(order);
    expect(after).toMatchObject({ status: "pending_payment", statusHistory: [], cancel: null });
    expect(after.payment).toMatchObject({ checkedAt: clock.now(), checkErrors: 0 });
  });

  it("cancels an order whose gateway order was never created without asking the gateway", async () => {
    const order = await pendingOrder(61);
    await (
      await getDb()
    )
      .collection<OrderDoc>(ORDERS_COLLECTION)
      .updateOne({ _id: order._id }, { $set: { "payment.gatewayOrderId": null } });

    expect(await run()).toMatchObject({ expired: 1 });
    expect((await reread(order)).status).toBe("cancelled");
    expect(calls.orderPayments).toEqual([]);
  });

  it("cancels an order with only an authorised payment (not ours until captured)", async () => {
    const order = await pendingOrder(61);
    await pay(order, "authorized");
    expect(await run()).toMatchObject({ captured: 0, expired: 1 });
    expect((await reread(order)).status).toBe("cancelled");
  });

  it("asks the gateway before cancelling an order step 1 did not reach, and captures it", async () => {
    // Step 1 takes the 50 never-checked orders; this one was checked a minute ago.
    await many(50, () => pendingOrder(20));
    const order = await pendingOrder(61);
    await pay(order);
    await setOrder(order, { "payment.checkedAt": new Date(clock.now().getTime() - MIN) });

    expect(await run()).toMatchObject({ captured: 1, expired: 0 });
    expect((await reread(order)).status).toBe("placed");
    expect(calls.orderPayments).toHaveLength(51);
  });

  it("checks an order once a run: step 2 reuses step 1's check", async () => {
    const unpaid = await pendingOrder(61);
    const failing = await pendingOrder(62);
    let first = true;
    install({
      fetchOrderPayments: async (id) => {
        if (id === failing.payment.gatewayOrderId && first) {
          first = false;
          throw new GatewayError("unavailable");
        }
        return fake.fetchOrderPayments(id);
      },
    });

    expect(await run()).toMatchObject({ expired: 1 });
    expect((await reread(unpaid)).status).toBe("cancelled");
    // Step 1's check of `failing` failed, so step 2 leaves it for the next run.
    expect((await reread(failing)).status).toBe("pending_payment");
    // Checked once by steps 1 and 2 together; the sweep then checks the cancelled one again.
    expect(calls.orderPayments.filter((id) => id === failing.payment.gatewayOrderId)).toHaveLength(
      1,
    );
    expect(await run()).toMatchObject({ expired: 1 });
  });

  it("never cancels an order while the gateway cannot say whether it was paid", async () => {
    const order = await pendingOrder(61);
    install({
      fetchOrderPayments: async () => {
        throw new GatewayError("unavailable");
      },
    });

    expect(await run()).toMatchObject({ captured: 0, expired: 0 });
    expect((await reread(order)).status).toBe("pending_payment");
  });

  it("cancels but never refunds an order whose captured payment is a mismatch", async () => {
    const order = await pendingOrder(61);
    await pay(order, "captured", order.totals.payablePaise - 100);

    expect(await run()).toMatchObject({ captured: 0, expired: 1 });
    expect(await run()).toMatchObject({ captured: 0, expired: 0 });
    const after = await reread(order);
    expect(after.status).toBe("cancelled");
    expect(after.payment).toMatchObject({ status: "pending", paymentId: null, refund: null });
    expect(calls.refunds).toEqual([]);
    const rows = await audits("payment.mismatch");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.meta).toMatchObject({ source: "reconcile", reason: "amount" });
  });

  it("handles at most 50 orders a run, least recently checked first", async () => {
    const orders = await many(51, (i) => pendingOrder(90 - i * 0.1));
    const pending = async () =>
      (await Promise.all(orders.map(reread))).filter((o) => o.status === "pending_payment");

    expect(await run()).toMatchObject({ expired: 50 });
    // Step 1 checked the 50 oldest, so step 2 took the one it had not checked first.
    expect((await reread(orders[50]!)).status).toBe("cancelled");
    expect(await pending()).toHaveLength(1);
    expect(await run()).toMatchObject({ expired: 1 });
    expect(await pending()).toHaveLength(0);
  });
});

describe("reconcile, gateway errors that never clear", () => {
  /** Makes `fetchOrderPayments` fail with `code` for the gateway orders of `orders`. */
  const failFor = (orders: OrderDoc[], code: GatewayError["code"]) => {
    const ids = new Set(orders.map((o) => o.payment.gatewayOrderId));
    install({
      fetchOrderPayments: async (id) => {
        if (ids.has(id)) throw new GatewayError(code);
        return fake.fetchOrderPayments(id);
      },
    });
  };

  it("treats a gateway order the gateway does not know as unpaid and cancels it at 60 minutes", async () => {
    const order = await pendingOrder(61);
    failFor([order], "not_found");
    expect(await run()).toMatchObject({ expired: 1 });
    expect((await reread(order)).status).toBe("cancelled");
  });

  it("rotates past 60 orders whose check keeps failing, so a new unpaid order is still cancelled", async () => {
    const stuck = await many(60, (i) => pendingOrder(120 - i * 0.1));
    const order = await pendingOrder(61);
    failFor(stuck, "rejected");

    expect(await run()).toMatchObject({ expired: 1 });
    expect((await reread(order)).status).toBe("cancelled");
    const after = await reread(stuck[0]!);
    expect(after.status).toBe("pending_payment");
    expect(after.payment).toMatchObject({ checkedAt: clock.now(), checkErrors: 1 });
  });

  it("stamps each check and resets the error count when a check succeeds", async () => {
    const order = await pendingOrder(20);
    failFor([order], "rejected");
    await run();
    expect((await reread(order)).payment).toMatchObject({ checkErrors: 1 });
    install();
    clock.advance(10 * MIN);
    await run();
    expect((await reread(order)).payment).toMatchObject({ checkedAt: clock.now(), checkErrors: 0 });
  });

  it("stops checking an order after 6 failed checks in a row and leaves it for staff", async () => {
    const order = await pendingOrder(20);
    failFor([order], "rejected");
    for (let i = 0; i < 6; i++) {
      await run(); // one check a run: step 2 reuses step 1's
      clock.advance(30 * MIN);
    }
    const blocked = await reread(order);
    expect(blocked.status).toBe("pending_payment");
    expect(blocked.payment).toMatchObject({ checkErrors: 6, checkBlocked: true });
    const rows = await audits("payment.check_blocked");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.meta).toMatchObject({ errors: 6, code: "rejected" });
    const before = calls.orderPayments.length;
    await run();
    expect(calls.orderPayments).toHaveLength(before);
    expect(await audits("payment.check_blocked")).toHaveLength(1);
  });

  it("never parks an order for an outage: 10 unavailable checks only rotate it", async () => {
    const order = await pendingOrder(20);
    failFor([order], "unavailable");
    for (let i = 0; i < 10; i++) {
      await run(); // one check a run
      clock.advance(10 * MIN);
    }
    expect(calls.orderPayments).toHaveLength(10);
    const after = await reread(order);
    expect(after.status).toBe("pending_payment");
    expect(after.payment).toMatchObject({ checkErrors: 0 });
    expect(after.payment.checkBlocked).toBeUndefined();
    expect(after.payment.checkedAt).toEqual(new Date(clock.now().getTime() - 10 * MIN));
    expect(await audits("payment.check_blocked")).toHaveLength(0);
  });

  it("only reads prepaid orders", async () => {
    const order = await pendingOrder(61);
    const cod = { ...order.payment, method: "cod" as const, gatewayOrderId: null };
    await setOrder(order, { payment: cod });
    expect(await run()).toMatchObject({ expired: 0 });
    expect((await reread(order)).status).toBe("pending_payment");
  });
});

describe("reconcile, step 3: run the refunds that are due", () => {
  it("refunds a cancelled order whose first refund failed, on the next run", async () => {
    const order = await dueRefund();
    install({ refund: async () => ({ refundId: "rfnd_failed1", status: "failed" }) });
    expect(await executeRefund(order._id, clock.now())).toBe("failed");
    install();

    expect(await run()).toMatchObject({ refunded: 1 });
    expect(calls.refunds).toEqual([order.payment.paymentId]);
    const after = await reread(order);
    expect(after.payment.status).toBe("refunded");
    expect(after.payment.refund).toMatchObject({ requestedAt: clock.now(), claimUntil: null });
    expect(await run()).toMatchObject({ refunded: 0 });
    expect(calls.refunds).toHaveLength(1);
  });

  it("skips a refund blocked for staff and never calls the gateway for it", async () => {
    const order = await dueRefund();
    await setOrder(order, { "payment.refund.blocked": "rejected" });

    expect(await run()).toMatchObject({ refunded: 0 });
    expect(calls.refunds).toEqual([]);
    expect((await reread(order)).payment.status).toBe("refund_pending");
  });

  it("leaves a refund another caller holds until its lease expires", async () => {
    const order = await dueRefund();
    await setOrder(order, {
      "payment.refund.claimUntil": new Date(clock.now().getTime() + REFUND_CLAIM_MS),
    });

    expect(await run()).toMatchObject({ refunded: 0 });
    expect(calls.refunds).toEqual([]);
    clock.advance(REFUND_CLAIM_MS);
    expect(await run()).toMatchObject({ refunded: 1 });
  });

  it("leaves a held order's flagged refund alone (it waits for the cancel)", async () => {
    const order = await dueRefund();
    await setOrder(order, { status: "on_hold", cancel: null });

    expect(await run()).toMatchObject({ refunded: 0 });
    expect(calls.refunds).toEqual([]);
  });

  it("leaves an unconfirmed refund to a later run, which adopts it once", async () => {
    const order = await dueRefund();
    install({
      refund: async (i) => {
        await fake.refund(i);
        throw new GatewayError("unavailable");
      },
    });
    expect(await run()).toMatchObject({ refunded: 0 });
    install();
    expect(await run()).toMatchObject({ refunded: 0 });
    clock.advance(REFUND_CLAIM_MS);

    expect(await run()).toMatchObject({ refunded: 1 });
    expect((await reread(order)).payment.status).toBe("refunded");
    const refunds = await (
      await getDb()
    )
      .collection(FAKE_GATEWAY_COLLECTION)
      .countDocuments({ type: "refund" });
    expect(refunds).toBe(1);
  });

  it("survives an error on one refund and still runs the others", async () => {
    const broken = await dueRefund();
    const order = await dueRefund();
    install({
      refund: async (i) => {
        if (i.paymentId === broken.payment.paymentId) throw new TypeError("boom");
        return fake.refund(i);
      },
    });

    expect(await run()).toMatchObject({ refunded: 1 });
    expect((await reread(order)).payment.status).toBe("refunded");
    expect((await reread(broken)).payment.status).toBe("refund_pending");
  });

  it("handles at most 50 refunds a run", async () => {
    await many(51, () => dueRefund());
    expect(await run()).toMatchObject({ refunded: 50 });
    expect(await run()).toMatchObject({ refunded: 1 });
  });
});

/** `order` turned into a delivered order with an approved return, as `decideReturn` leaves it. */
const approveReturn = (order: OrderDoc) =>
  setOrder(order, {
    status: "delivered",
    cancel: null,
    return: {
      reason: "damaged",
      reportedAt: clock.now(),
      openedAt: clock.now(),
      openedBy: order.userId,
      status: "approved",
      decidedAt: clock.now(),
      decidedBy: order.userId,
      settlement: "gateway",
      note: null,
    },
  });

describe("reconcile, a delivered order with an approved return (D9)", () => {
  it("refunds one whose first refund was unconfirmed, on a later run", async () => {
    const order = await dueRefund();
    await approveReturn(order);
    install({
      refund: async (i) => {
        await fake.refund(i);
        throw new GatewayError("unavailable");
      },
    });
    expect(await executeRefund(order._id, clock.now())).toBe("refund_unconfirmed");
    install();
    clock.advance(REFUND_CLAIM_MS);

    expect(await run()).toMatchObject({ refunded: 1 });
    const after = await reread(order);
    expect(after.status).toBe("delivered");
    expect(after.payment.status).toBe("refunded");
    const refunds = await (
      await getDb()
    )
      .collection(FAKE_GATEWAY_COLLECTION)
      .countDocuments({ type: "refund" });
    expect(refunds).toBe(1);
  });

  it("retries one whose first refund failed", async () => {
    const order = await dueRefund();
    await approveReturn(order);
    install({ refund: async () => ({ refundId: "rfnd_failed2", status: "failed" }) });
    expect(await executeRefund(order._id, clock.now())).toBe("failed");
    install();

    expect(await run()).toMatchObject({ refunded: 1 });
    expect((await reread(order)).payment.status).toBe("refunded");
  });

  it("polls a requested refund of a returned order and settles it", async () => {
    const order = await requestedRefund(61, "processed");
    await approveReturn(order);

    expect(await run()).toMatchObject({ polled: 1 });
    const after = await reread(order);
    expect(after.status).toBe("delivered");
    expect(after.payment.status).toBe("refunded");
    expect(await audits("refund.processed")).toHaveLength(1);
  });

  it("leaves a delivered order whose return is open or rejected alone", async () => {
    for (const status of ["open", "rejected"] as const) {
      const order = await dueRefund();
      await approveReturn(order);
      await setOrder(order, { "return.status": status });
    }
    expect(await run()).toMatchObject({ refunded: 0, polled: 0 });
    expect(calls.refunds).toEqual([]);
  });
});

describe("reconcile, step 4: poll refunds requested over an hour ago", () => {
  it("marks a refund the gateway processed as refunded", async () => {
    const order = await requestedRefund(61, "processed");

    expect(await run()).toMatchObject({ polled: 1, refunded: 0 });
    const after = await reread(order);
    expect(after.payment.status).toBe("refunded");
    expect(after.payment.refund?.processedAt).toEqual(clock.now());
    expect(await audits("refund.processed")).toHaveLength(1);
  });

  it("leaves a refund the gateway still has pending, and one requested 59 minutes ago", async () => {
    const pending = await requestedRefund(61, "pending");
    const young = await requestedRefund(59, "processed");

    expect(await run()).toMatchObject({ polled: 0 });
    expect(calls.fetchRefunds).toEqual([pending.payment.refund?.id]);
    expect((await reread(pending)).payment.status).toBe("refund_pending");
    expect((await reread(young)).payment.status).toBe("refund_pending");
  });

  it("releases a refund the gateway failed, so the next run asks again", async () => {
    const order = await requestedRefund(61, "failed");

    expect(await run()).toMatchObject({ polled: 1 });
    const after = await reread(order);
    expect(after.payment.status).toBe("refund_pending");
    expect(after.payment.refund).toMatchObject({ id: null, requestedAt: null });
    expect((await audits("refund.failed"))[0]!.meta).toMatchObject({ reason: "refund_failed" });
    await run();
    expect(calls.refunds).toEqual([order.payment.paymentId]);
  });

  it("skips a refund the gateway cannot find and still polls the others", async () => {
    const lost = await requestedRefund(62, "processed");
    await (
      await getDb()
    )
      .collection<{ _id: string }>(FAKE_GATEWAY_COLLECTION)
      .deleteOne({ _id: lost.payment.refund!.id! });
    const order = await requestedRefund(61, "processed");

    expect(await run()).toMatchObject({ polled: 1 });
    expect((await reread(lost)).payment.status).toBe("refund_pending");
    expect((await reread(order)).payment.status).toBe("refunded");
  });

  it("polls the least recently polled first, so two runs cover 60 refunds still pending", async () => {
    const all = await many(60, (i) => requestedRefund(61 + i * 0.1, "pending"));

    expect(await run()).toMatchObject({ polled: 0 });
    expect(calls.fetchRefunds).toHaveLength(50);
    expect((await reread(all[59]!)).payment.refund?.polledAt).toEqual(clock.now());
    clock.advance(10 * MIN);
    expect(await run()).toMatchObject({ polled: 0 });
    expect(calls.fetchRefunds).toHaveLength(100);
    expect(new Set(calls.fetchRefunds)).toEqual(new Set(all.map((o) => o.payment.refund!.id)));
  });

  it("handles at most 50 refunds a run", async () => {
    await many(51, () => requestedRefund(61, "processed"));
    expect(await run()).toMatchObject({ polled: 50 });
    expect(await run()).toMatchObject({ polled: 1 });
  });
});

/** An order the cron cancelled `ageMin` minutes ago as unpaid; its gateway order still exists. */
async function expiredOrder(
  ageMin: number,
  reason = "payment_not_completed",
  by: "system" | "customer" = "system",
  from = "pending_payment",
): Promise<OrderDoc> {
  const order = await pendingOrder(ageMin + 61);
  const at = new Date(clock.now().getTime() - ageMin * MIN);
  await setOrder(order, {
    status: "cancelled",
    cancel: { reason, note: null, by },
    statusHistory: [{ from, to: "cancelled", at, by, reason }],
  });
  return reread(order);
}

describe("reconcile, sweep: a payment captured after a cancel from pending_payment", () => {
  it("refunds an order cancelled while its payment was only authorised, once it is captured", async () => {
    const order = await pendingOrder(61);
    const { paymentId } = await pay(order, "authorized");
    expect(await run()).toMatchObject({ expired: 1 });
    // Captured after the cancel, and its webhook was lost.
    await (
      await getDb()
    )
      .collection<{ _id: string }>(FAKE_GATEWAY_COLLECTION)
      .updateOne({ _id: paymentId }, { $set: { status: "captured" } });
    clock.advance(10 * MIN);

    expect(await run()).toMatchObject({ lateRefunds: 1 });
    const after = await reread(order);
    expect(after.status).toBe("cancelled");
    expect(after.payment).toMatchObject({ paymentId, status: "refunded" });
    expect(calls.refunds).toEqual([paymentId]);
    clock.advance(10 * MIN);
    expect(await run()).toMatchObject({ lateRefunds: 0 });
    expect(calls.refunds).toHaveLength(1);
  });

  it("refunds a capture that landed between the check and the cancel", async () => {
    const order = await expiredOrder(5);
    const { paymentId } = await pay(order);

    expect(await run()).toMatchObject({ lateRefunds: 1 });
    expect((await reread(order)).payment).toMatchObject({ paymentId, status: "refunded" });
    expect((await audits("payment.paid"))[0]!.meta).toMatchObject({
      source: "reconcile",
      late: true,
    });
  });

  it("never refunds a mismatched capture on a cancelled order", async () => {
    const order = await expiredOrder(5);
    await pay(order, "captured", order.totals.payablePaise - 100);

    expect(await run()).toMatchObject({ lateRefunds: 0 });
    expect(calls.refunds).toEqual([]);
    expect(await audits("payment.mismatch")).toHaveLength(1);
  });

  it("checks each order at most once per run, even when two runs overlap", async () => {
    const order = await expiredOrder(5);
    await Promise.all([run(), run()]);
    expect(calls.orderPayments).toEqual([order.payment.gatewayOrderId]);
    expect((await reread(order)).payment.sweptAt).toEqual(clock.now());
    await run();
    expect(calls.orderPayments).toHaveLength(1);
    clock.advance(10 * MIN);
    await run();
    expect(calls.orderPayments).toHaveLength(2);
  });

  it("refunds a customer's cancel of an unpaid order paid afterwards, its webhook lost", async () => {
    const order = await expiredOrder(5, "ordered_by_mistake", "customer");
    const { paymentId } = await pay(order); // paid in a checkout tab left open

    expect(await run()).toMatchObject({ lateRefunds: 1 });
    const after = await reread(order);
    expect(after.cancel).toMatchObject({ reason: "ordered_by_mistake", by: "customer" });
    expect(after.payment).toMatchObject({ paymentId, status: "refunded" });
    expect(calls.refunds).toEqual([paymentId]);
  });

  it("reads only cancels from pending_payment in the last 24 hours", async () => {
    await expiredOrder(24 * 60 + 1);
    await expiredOrder(5, "ordered_by_mistake", "customer", "placed");
    expect(await run()).toMatchObject({ lateRefunds: 0 });
    expect(calls.orderPayments).toEqual([]);
  });

  it("covers 60 cancelled orders in two runs, least recently swept first", async () => {
    const all = await many(60, (i) => expiredOrder(5 + i * 0.1));
    await run();
    expect(calls.orderPayments).toHaveLength(50);
    clock.advance(10 * MIN);
    await run();
    expect(new Set(calls.orderPayments)).toEqual(new Set(all.map((o) => o.payment.gatewayOrderId)));
  });
});

const DAY = 24 * 60 * MIN;

/** An order put on hold by staff `ageMs` ago; `paid` makes it a prepaid paid order (flagged). */
async function heldOrder(ageMs: number, paid = true): Promise<OrderDoc> {
  const order = await pendingOrder(30);
  const heldAt = new Date(clock.now().getTime() - ageMs);
  const hold = { from: "placed", to: "on_hold", at: heldAt, by: "staff", reason: "rx_rejected" };
  const set: Record<string, unknown> = { status: "on_hold", statusHistory: [hold] };
  if (paid) {
    const { paymentId } = await pay(order);
    set["payment.status"] = "refund_pending";
    set["payment.paymentId"] = paymentId;
    set["payment.refund"] = { id: null, claimUntil: null, requestedAt: null, processedAt: null };
  } else {
    set.payment = { ...order.payment, method: "cod", gatewayOrderId: null };
  }
  await setOrder(order, set);
  return reread(order);
}

describe("reconcile, step 5: cancel orders on hold for 7 days", () => {
  it("cancels a paid order held 7 days and 1 minute as the system and refunds it", async () => {
    const order = await heldOrder(7 * DAY + MIN);

    expect(await run()).toMatchObject({ holdsCancelled: 1, refunded: 0 });
    const after = await reread(order);
    expect(after.status).toBe("cancelled");
    expect(after.cancel).toEqual({ reason: "prescription_not_approved", note: null, by: "system" });
    expect(after.statusHistory.at(-1)).toEqual({
      from: "on_hold",
      to: "cancelled",
      at: clock.now(),
      by: "system",
      reason: "prescription_not_approved",
    });
    expect(calls.refunds).toEqual([order.payment.paymentId]);
    expect(after.payment.status).toBe("refunded");
  });

  it("leaves an order held 6 days untouched", async () => {
    const order = await heldOrder(6 * DAY);
    expect(await run()).toMatchObject({ holdsCancelled: 0 });
    expect(await reread(order)).toEqual(order);
  });

  it("times the hold from its last history entry, not from the last write", async () => {
    const stale = await heldOrder(8 * DAY);
    await setOrder(stale, { updatedAt: clock.now() });
    const reheld = await heldOrder(8 * DAY);
    const hold = { ...reheld.statusHistory[0]!, at: new Date(clock.now().getTime() - DAY) };
    await setOrder(reheld, { statusHistory: [...reheld.statusHistory, hold] });

    expect(await run()).toMatchObject({ holdsCancelled: 1 });
    expect((await reread(stale)).status).toBe("cancelled");
    expect((await reread(reheld)).status).toBe("on_hold");
  });

  it("cancels a held cash-on-delivery order without a refund", async () => {
    const order = await heldOrder(7 * DAY + MIN, false);
    expect(await run()).toMatchObject({ holdsCancelled: 1 });
    expect((await reread(order)).status).toBe("cancelled");
    expect(calls.refunds).toEqual([]);
  });

  it("keeps the cancel when its refund throws, and refunds it on the next run", async () => {
    const order = await heldOrder(7 * DAY + MIN);
    install({
      refund: async () => {
        throw new TypeError("boom");
      },
    });
    expect(await run()).toMatchObject({ holdsCancelled: 1, refunded: 0 });
    expect((await reread(order)).status).toBe("cancelled");
    install();
    clock.advance(REFUND_CLAIM_MS);

    expect(await run()).toMatchObject({ holdsCancelled: 0, refunded: 1 });
    expect((await reread(order)).payment.status).toBe("refunded");
  });

  it("handles at most 50 orders a run", async () => {
    await many(51, () => heldOrder(8 * DAY, false));
    expect(await run()).toMatchObject({ holdsCancelled: 50 });
    expect(await run()).toMatchObject({ holdsCancelled: 1 });
  });
});

describe("reconcile, time budget", () => {
  it("stops a step past its budget, so the later steps still run", async () => {
    const orders: OrderDoc[] = [];
    for (let i = 0; i < 20; i++) {
      const order = await pendingOrder(40 - i * 0.1);
      await pay(order);
      orders.push(order);
    }
    const due = await dueRefund();
    // Each gateway lookup takes 2 s of the clock: a slow gateway.
    install({
      fetchOrderPayments: async (id) => {
        clock.advance(2_000);
        return fake.fetchOrderPayments(id);
      },
    });

    const counts = await run();
    expect(counts.captured).toBeGreaterThan(0);
    expect(counts.captured).toBeLessThanOrEqual(STEP_BUDGET_MS / 2_000 + 1);
    expect(counts.refunded).toBe(1);
    expect((await reread(due)).payment.status).toBe("refunded");
    const left = (await Promise.all(orders.map(reread))).filter(
      (o) => o.status === "pending_payment",
    );
    expect(left.length).toBe(20 - counts.captured);
  });
});

describe("reconcile, run deadline", () => {
  it("starts no new step once the run has used RUN_BUDGET_MS", async () => {
    const slow = await pendingOrder(20);
    const due = await dueRefund();
    install({
      fetchOrderPayments: async (id) => {
        if (id === slow.payment.gatewayOrderId) clock.advance(RUN_BUDGET_MS + 1_000);
        return fake.fetchOrderPayments(id);
      },
    });

    expect(await run()).toMatchObject({ refunded: 0 });
    expect(calls.refunds).toEqual([]);
    install();
    expect(await run()).toMatchObject({ refunded: 1 });
    expect((await reread(due)).payment.status).toBe("refunded");
  });
});

describe("reconcile, overlapping runs", () => {
  it("applies each capture and each cancel once when two runs overlap", async () => {
    const paid = await pendingOrder(20);
    await pay(paid);
    const unpaid = await pendingOrder(61);

    const [a, b] = await Promise.all([run(), run()]);
    expect(a.captured + b.captured).toBe(1);
    expect(a.expired + b.expired).toBe(1);
    expect((await reread(paid)).statusHistory).toHaveLength(1);
    expect((await reread(unpaid)).statusHistory).toHaveLength(1);
    expect(await audits("payment.paid")).toHaveLength(1);
    expect(await audits("order.status")).toHaveLength(2);
  });

  it("requests each due refund once and settles each polled refund once", async () => {
    const due = await dueRefund();
    const polled = await requestedRefund(61, "processed");

    const [a, b] = await Promise.all([run(), run()]);
    expect(a.refunded + b.refunded).toBe(1);
    expect(a.polled + b.polled).toBe(1);
    expect(calls.refunds).toEqual([due.payment.paymentId]);
    expect((await reread(due)).payment.status).toBe("refunded");
    expect((await reread(polled)).payment.status).toBe("refunded");
    expect(await audits("refund.requested")).toHaveLength(1);
    expect(await audits("refund.processed")).toHaveLength(2);
  });

  it("cancels and refunds a stale hold once", async () => {
    const order = await heldOrder(7 * DAY + MIN);

    const [a, b] = await Promise.all([run(), run()]);
    expect(a.holdsCancelled + b.holdsCancelled).toBe(1);
    expect(calls.refunds).toEqual([order.payment.paymentId]);
    expect((await reread(order)).statusHistory).toHaveLength(2);
    expect(await audits("refund.requested")).toHaveLength(1);
  });
});
