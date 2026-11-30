import { getDeps } from "../deps.ts";
import { GatewayError } from "../providers/types.ts";
import { findOrderForUser, setGatewayOrderId, type OrderDoc } from "./orders.ts";

/** What the browser checkout needs to take the payment of one order. */
export type GatewayHandoff = {
  gatewayOrderId: string;
  amountPaise: number;
  keyId: string;
  number: string;
};

export type EnsureGatewayResult =
  | { ok: true; handoff: GatewayHandoff }
  | { ok: false; error: "not_payable" | "gateway_unavailable" };

/**
 * The gateway order a prepaid `pending_payment` order is paid through, created at most once per
 * order: a stored `payment.gatewayOrderId` is reused, else one is created for the order's payable
 * (receipt = the order number) and linked with a write conditional on none being stored. When
 * that write loses (a concurrent call linked one first, or the order left `pending_payment`), the
 * order is read again and its stored id handed off, or `not_payable`. The losing call's gateway
 * order is never paid, and Razorpay expires it. A gateway failure is `gateway_unavailable`, and
 * nothing is stored, so a retry (`/pay`) creates one then.
 */
export async function ensureGatewayOrder(order: OrderDoc, now: Date): Promise<EnsureGatewayResult> {
  if (order.payment.method !== "prepaid" || order.status !== "pending_payment") {
    return { ok: false, error: "not_payable" };
  }
  const gateway = getDeps().payments;
  const keyId = gateway.publicKeyId;
  if (keyId === null) return { ok: false, error: "gateway_unavailable" };
  const handoff = (gatewayOrderId: string): EnsureGatewayResult => ({
    ok: true,
    handoff: {
      gatewayOrderId,
      amountPaise: order.totals.payablePaise,
      keyId,
      number: order.number,
    },
  });
  if (order.payment.gatewayOrderId !== null) return handoff(order.payment.gatewayOrderId);

  let created: { gatewayOrderId: string };
  try {
    created = await gateway.createOrder({
      amountPaise: order.totals.payablePaise,
      receipt: order.number,
      notes: { orderId: order._id.toHexString() },
    });
  } catch (e) {
    if (e instanceof GatewayError) return { ok: false, error: "gateway_unavailable" };
    throw e;
  }
  if (await setGatewayOrderId(order._id, created.gatewayOrderId, now)) {
    return handoff(created.gatewayOrderId);
  }
  const current = await findOrderForUser(order.number, order.userId);
  const stored = current?.payment.gatewayOrderId ?? null;
  return current?.status === "pending_payment" && stored !== null
    ? handoff(stored)
    : { ok: false, error: "not_payable" };
}
