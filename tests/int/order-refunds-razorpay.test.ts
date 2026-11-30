import { randomBytes } from "node:crypto";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import { ORDERS_COLLECTION, type OrderDoc } from "@/server/orders/orders";
import { executeRefund, REFUND_CLAIM_MS } from "@/server/orders/refunds";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import { createRazorpay } from "@/server/providers/razorpay";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder } from "../helpers/orders";
import {
  RAZORPAY_BASE,
  msPay,
  newRazorpayState,
  razorpayHandlers,
  type RazorpayState,
  type RzpRefund,
} from "../helpers/razorpay-msw";

/**
 * executeRefund against the Razorpay adapter (MSW emulation), for the two cases only a real
 * gateway shows: a refund POST whose response is lost, and a refund Razorpay answers `failed`.
 */
const hex = (n: number) => randomBytes(n).toString("hex");
const keyId = `rzp_test_${hex(7)}`;
const keySecret = hex(16);
const env = {
  RAZORPAY_KEY_ID: keyId,
  RAZORPAY_KEY_SECRET: keySecret,
  RAZORPAY_WEBHOOK_SECRET: hex(16),
};
const REFUND_POST = `${RAZORPAY_BASE}/payments/:id/refund`;

let state: RazorpayState;
let clock: ReturnType<typeof installClock>;
const server = setupServer();

beforeAll(async () => {
  resetDepsForTests();
  server.listen({ onUnhandledFrame: "error" });
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  server.close();
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  clock = installClock("2026-11-29T05:00:00Z");
  await clearCollections(ORDERS_COLLECTION, PRESCRIPTIONS_COLLECTION, "audit_logs");
  state = newRazorpayState(keyId, keySecret);
  server.use(...razorpayHandlers(state));
  setDepsForTests({ payments: createRazorpay(env as never) });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});

/** A prepaid order paid at the emulated Razorpay, then cancelled with its refund due. */
async function seedDueRefund(): Promise<OrderDoc> {
  const base = await seedOrder();
  const { gatewayOrderId } = await createRazorpay(env as never).createOrder({
    amountPaise: base.totals.payablePaise,
    receipt: base.number,
    notes: {},
  });
  const { paymentId } = msPay(state, gatewayOrderId, base.totals.payablePaise);
  const order: OrderDoc = {
    ...base,
    status: "cancelled",
    cancel: { reason: "ordered_by_mistake", note: null, by: "customer" },
    payment: {
      method: "prepaid",
      status: "refund_pending",
      gatewayOrderId,
      paymentId,
      paidAt: clock.now(),
      codCollectedAt: null,
      refund: { id: null, claimUntil: null, requestedAt: null, processedAt: null },
    },
  };
  await (
    await getDb()
  )
    .collection<OrderDoc>(ORDERS_COLLECTION)
    .replaceOne({ _id: base._id }, order);
  return order;
}

/** The next refund POST is created at Razorpay with `status`, and answered by `respond`. */
function nextRefundPost(status: RzpRefund["status"], respond: (r: RzpRefund) => Response): void {
  server.use(
    http.post(
      REFUND_POST,
      async ({ request, params }) => {
        const body = (await request.json()) as { amount: number; receipt: string };
        state.calls.push({ method: "POST", path: `/payments/${String(params.id)}/refund` });
        const refund: RzpRefund = {
          id: `rfnd_T${String(state.next++).padStart(6, "0")}`,
          payment_id: String(params.id),
          amount: body.amount,
          receipt: body.receipt,
          status,
        };
        state.refunds.set(refund.id, refund);
        return respond(refund);
      },
      { once: true },
    ),
  );
}

const reread = async (o: OrderDoc) =>
  (await (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION).findOne({ _id: o._id }))!;
const refundPosts = () =>
  state.calls.filter((c) => c.method === "POST" && c.path.endsWith("/refund"));

describe("executeRefund with Razorpay", () => {
  it("keeps the lease when the refund POST landed but its answer was lost, then adopts that refund", async () => {
    const order = await seedDueRefund();
    // Razorpay created the refund; the response never reached us (a gateway timeout).
    nextRefundPost("pending", () => new HttpResponse(null, { status: 504 }));

    expect(await executeRefund(order._id, clock.now())).toBe("refund_unconfirmed");
    const held = await reread(order);
    expect(held.payment.refund).toMatchObject({
      id: null,
      claimUntil: new Date(clock.now().getTime() + REFUND_CLAIM_MS),
    });
    // The lease is not released early: a retry inside it does not reach Razorpay.
    clock.advance(REFUND_CLAIM_MS - 1);
    expect(await executeRefund(order._id, clock.now())).toBe("busy");

    clock.advance(1);
    expect(await executeRefund(order._id, clock.now())).toBe("requested");
    expect(state.refunds.size).toBe(1);
    expect(refundPosts()).toHaveLength(1);
    const [only] = [...state.refunds.values()];
    expect(only!.receipt).toBe(`rf_${order.number}`);
    expect((await reread(order)).payment.refund?.id).toBe(only!.id);
  });

  it("releases the lease on a failed refund, and the retry goes out as rf_<number>_2", async () => {
    const order = await seedDueRefund();
    nextRefundPost("failed", (r) => HttpResponse.json(r));

    expect(await executeRefund(order._id, clock.now())).toBe("failed");
    expect((await reread(order)).payment.refund).toMatchObject({ id: null, claimUntil: null });

    expect(await executeRefund(order._id, clock.now())).toBe("processed");
    expect([...state.refunds.values()].map((r) => [r.receipt, r.status])).toEqual([
      [`rf_${order.number}`, "failed"],
      [`rf_${order.number}_2`, "processed"],
    ]);
    expect((await reread(order)).payment.status).toBe("refunded");
  });

  it("blocks for staff when the payment was already refunded outside our receipt", async () => {
    const order = await seedDueRefund();
    // Staff refunded it by hand in the Razorpay dashboard: no rf_ receipt.
    const payment = state.payments.get(order.payment.paymentId!)!;
    state.refunds.set("rfnd_manual", {
      id: "rfnd_manual",
      payment_id: payment.id,
      amount: payment.amount,
      receipt: null,
      status: "processed",
    });
    payment.status = "refunded";

    expect(await executeRefund(order._id, clock.now())).toBe("blocked");
    expect((await reread(order)).payment.refund).toMatchObject({
      id: null,
      claimUntil: null,
      blocked: "already_refunded",
    });
    clock.advance(REFUND_CLAIM_MS);
    expect(await executeRefund(order._id, clock.now())).toBe("not_due");
    expect(refundPosts()).toHaveLength(1);
    expect(state.refunds.size).toBe(1);
  });

  it("never blocks a refund over a wrong key: a 401 keeps the lease for a retry", async () => {
    const order = await seedDueRefund();
    setDepsForTests({
      payments: createRazorpay({ ...env, RAZORPAY_KEY_SECRET: hex(16) } as never),
    });
    expect(await executeRefund(order._id, clock.now())).toBe("failed");
    const after = await reread(order);
    expect(after.payment.refund?.blocked ?? null).toBeNull();
    expect(after.payment.refund?.claimUntil).toEqual(
      new Date(clock.now().getTime() + REFUND_CLAIM_MS),
    );
    expect(refundPosts()).toHaveLength(0);

    setDepsForTests({ payments: createRazorpay(env as never) });
    clock.advance(REFUND_CLAIM_MS);
    expect(await executeRefund(order._id, clock.now())).toBe("processed");
  });
});
