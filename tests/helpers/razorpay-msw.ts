import { createHmac } from "node:crypto";
import { HttpResponse, http } from "msw";
import type { PayOutcome } from "./payment-contract";

export const RAZORPAY_BASE = "https://api.razorpay.com/v1";

type RzpOrder = {
  id: string;
  amount: number;
  currency: "INR";
  receipt: string;
  notes: Record<string, string>;
};
type RzpPayment = {
  id: string;
  order_id: string;
  amount: number;
  currency: "INR";
  status: "created" | "authorized" | "captured" | "refunded" | "failed";
};
export type RzpRefund = {
  id: string;
  payment_id: string;
  amount: number;
  receipt: string | null;
  status: "pending" | "processed" | "failed";
};

/** What the emulated Razorpay holds, plus a log of every request it answered. */
export type RazorpayState = {
  keyId: string;
  keySecret: string;
  orders: Map<string, RzpOrder>;
  payments: Map<string, RzpPayment>;
  refunds: Map<string, RzpRefund>;
  calls: { method: string; path: string }[];
  next: number;
};

export function newRazorpayState(keyId: string, keySecret: string): RazorpayState {
  return {
    keyId,
    keySecret,
    orders: new Map(),
    payments: new Map(),
    refunds: new Map(),
    calls: [],
    next: 1,
  };
}

const newId = (state: RazorpayState, prefix: string) =>
  `${prefix}_T${String(state.next++).padStart(6, "0")}`;

const errorJson = (status: number, description: string) =>
  HttpResponse.json({ error: { code: "BAD_REQUEST_ERROR", description } }, { status });
/** Razorpay's answer to an id it does not know: 400, not 404. */
const unknownId = () => errorJson(400, "The id provided does not exist");

/**
 * Pays a gateway order the way Razorpay's checkout would, in any outcome and for any amount, and
 * returns what the checkout callback carries. The signature is `HMAC-SHA256(key_secret,
 * "<order_id>|<payment_id>")`; the adapter's own check is verified against Razorpay's published
 * format independently, in the known-answer test.
 */
export function msPay(
  state: RazorpayState,
  orderId: string,
  amount: number,
  outcome: PayOutcome = "captured",
): { paymentId: string; signature: string } {
  const id = newId(state, "pay");
  state.payments.set(id, {
    id,
    order_id: orderId,
    amount,
    currency: "INR",
    status: outcome,
  });
  const signature = createHmac("sha256", state.keySecret).update(`${orderId}|${id}`).digest("hex");
  return { paymentId: id, signature };
}

/** A stateful emulation of the five Razorpay endpoints the adapter uses, with Basic auth checked. */
export function razorpayHandlers(state: RazorpayState) {
  const expected = `Basic ${Buffer.from(`${state.keyId}:${state.keySecret}`).toString("base64")}`;
  const unauthorised = () =>
    HttpResponse.json(
      { error: { code: "BAD_REQUEST_ERROR", description: "Authentication failed" } },
      { status: 401 },
    );
  const seen = (request: Request) => {
    const url = new URL(request.url);
    state.calls.push({ method: request.method, path: url.pathname.replace("/v1", "") });
  };
  const refundsOf = (paymentId: string) =>
    [...state.refunds.values()].filter((r) => r.payment_id === paymentId);
  const refundedOf = (paymentId: string) =>
    refundsOf(paymentId)
      .filter((r) => r.status !== "failed")
      .reduce((sum, r) => sum + r.amount, 0);
  const shown = (p: RzpPayment) => ({ ...p, amount_refunded: refundedOf(p.id) });

  return [
    http.post(`${RAZORPAY_BASE}/orders`, async ({ request }) => {
      seen(request);
      if (request.headers.get("authorization") !== expected) return unauthorised();
      const body = (await request.json()) as Partial<RzpOrder>;
      if (
        !Number.isInteger(body.amount) ||
        (body.amount as number) < 100 ||
        body.currency !== "INR"
      ) {
        return errorJson(400, "Invalid amount or currency");
      }
      const order: RzpOrder = {
        id: newId(state, "order"),
        amount: body.amount as number,
        currency: "INR",
        receipt: String(body.receipt ?? ""),
        notes: body.notes ?? {},
      };
      state.orders.set(order.id, order);
      return HttpResponse.json(order);
    }),
    http.get(`${RAZORPAY_BASE}/orders/:id/payments`, ({ request, params }) => {
      seen(request);
      if (request.headers.get("authorization") !== expected) return unauthorised();
      if (!state.orders.has(String(params.id))) return unknownId();
      const items = [...state.payments.values()].filter((p) => p.order_id === params.id).map(shown);
      return HttpResponse.json({ entity: "collection", count: items.length, items });
    }),
    http.get(`${RAZORPAY_BASE}/payments/:id/refunds/:rid`, ({ request, params }) => {
      seen(request);
      if (request.headers.get("authorization") !== expected) return unauthorised();
      const refund = state.refunds.get(String(params.rid));
      if (!refund || refund.payment_id !== params.id) return unknownId();
      return HttpResponse.json(refund);
    }),
    http.get(`${RAZORPAY_BASE}/payments/:id/refunds`, ({ request, params }) => {
      seen(request);
      if (request.headers.get("authorization") !== expected) return unauthorised();
      if (!state.payments.has(String(params.id))) return unknownId();
      const items = refundsOf(String(params.id));
      return HttpResponse.json({ entity: "collection", count: items.length, items });
    }),
    http.post(`${RAZORPAY_BASE}/payments/:id/refund`, async ({ request, params }) => {
      seen(request);
      if (request.headers.get("authorization") !== expected) return unauthorised();
      const payment = state.payments.get(String(params.id));
      if (!payment) return unknownId();
      const body = (await request.json()) as { amount?: number; receipt?: string; speed?: string };
      const refunded = refundedOf(payment.id);
      if (payment.status !== "captured") return errorJson(400, "Payment is not captured");
      if (!Number.isInteger(body.amount) || (body.amount as number) > payment.amount - refunded) {
        return errorJson(400, "Refund amount exceeds the captured amount");
      }
      const refund: RzpRefund = {
        id: newId(state, "rfnd"),
        payment_id: payment.id,
        amount: body.amount as number,
        receipt: body.receipt ?? null,
        status: "processed",
      };
      state.refunds.set(refund.id, refund);
      if (refund.amount === payment.amount - refunded) payment.status = "refunded";
      return HttpResponse.json(refund);
    }),
    http.get(`${RAZORPAY_BASE}/payments/:id`, ({ request, params }) => {
      seen(request);
      if (request.headers.get("authorization") !== expected) return unauthorised();
      const payment = state.payments.get(String(params.id));
      return payment ? HttpResponse.json(shown(payment)) : unknownId();
    }),
  ];
}
