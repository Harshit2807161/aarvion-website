import type { ObjectId } from "mongodb";
import { getDeps } from "../deps.ts";
import { GatewayError } from "../providers/types.ts";
import {
  blockRefund,
  claimRefund,
  recordRefundRequested,
  releaseRefundClaim,
  type RefundFailure,
} from "./orders.ts";

/**
 * Refunds: full refunds only, of a cancelled order whose payment is `refund_pending`. Money
 * leaves only through `executeRefund`, which holds the order's refund lease
 * (`payment.refund.claimUntil`) while it calls the gateway, so two callers (the cancel, the
 * cron) never both refund. Every order write is a store function in `orders.ts`. Logs carry ids
 * and error names only.
 */

/** How long a refund lease lasts; an expired lease (a crashed run) can be taken over. */
export const REFUND_CLAIM_MS = 300_000;

/** The gateway receipt of an order's refund; the gateway returns an existing refund for it. */
export const refundReceipt = (number: string): string => `rf_${number}`;

export type RefundOutcome =
  "requested" | "processed" | "not_due" | "busy" | "failed" | "refund_unconfirmed";

/**
 * Refunds the order in full, once:
 * 1. Claims the refund lease (`claimRefund`): `not_due` when the order has no due refund (not
 *    cancelled, not `refund_pending`, held, unpaid or already requested), `busy` while another
 *    caller holds the lease, timed by a fresh `getDeps().now()` (a caller's `now` may be stale).
 * 2. The amount is the order's stored `totals.payablePaise`, and it must equal the amount the
 *    gateway captured (`fetchPayment`); nothing comes from a caller.
 * 3. Asks the gateway for the refund with receipt `rf_<number>`, and records its answer
 *    (`recordRefundRequested`): `processed` marks the order refunded, `pending` is `requested`
 *    (the webhook or the cron's poll finishes it).
 * 4. A captured amount that differs from the total is never refunded: the refund is blocked
 *    (`blockRefund`, a `refund.mismatch` row) and no later run retries it; staff resolve it.
 * 5. The lease is given back (`failed`, with a `refund.failed` row, so the cron retries) only
 *    when no refund can have been created: an explicit `failed` answer, an error from the
 *    payment lookup before the POST, or a `rejected`, `not_found` or `payments_disabled`
 *    refusal. An `unavailable` from the refund call (a timeout, a network error, a 5xx) is
 *    ambiguous: the POST may have landed, so the lease is kept until it expires and the result
 *    is `refund_unconfirmed`. The next attempt's gateway call first lists the payment's refunds
 *    and adopts a pending or processed one with this receipt, so it never refunds twice. Any
 *    other error is rethrown and the lease expires on its own.
 */
export async function executeRefund(orderId: ObjectId, now: Date): Promise<RefundOutcome> {
  const claim = await claimRefund({ orderId, now: getDeps().now(), leaseMs: REFUND_CLAIM_MS });
  if (!claim.ok) return claim.reason;
  const { order, claimUntil } = claim;
  const paymentId = order.payment.paymentId as string;
  const amountPaise = order.totals.payablePaise;
  const gateway = getDeps().payments;

  const fail = async (reason: RefundFailure): Promise<"failed"> => {
    console.error("refund failed", orderId.toHexString(), reason);
    await releaseRefundClaim({ orderId, claimUntil, amountPaise, reason, now });
    return "failed";
  };

  // Before the POST: no refund can exist yet, so any gateway error gives the lease back.
  let capturedPaise;
  try {
    capturedPaise = (await gateway.fetchPayment(paymentId)).amountPaise;
  } catch (e) {
    if (e instanceof GatewayError) return await fail(e.code);
    throw e;
  }
  if (capturedPaise !== amountPaise) {
    // Never refund an amount we cannot explain, and never retry it: staff decide (phase D).
    console.error("refund blocked", orderId.toHexString(), "amount_mismatch");
    await blockRefund({ orderId, claimUntil, amountPaise, capturedPaise, now });
    return "failed";
  }

  let refund;
  try {
    refund = await gateway.refund({ paymentId, amountPaise, receipt: refundReceipt(order.number) });
  } catch (e) {
    if (!(e instanceof GatewayError)) throw e;
    if (e.code === "unavailable") {
      // The refund may exist: keep the lease, and let the next attempt adopt it by receipt.
      console.error("refund unconfirmed", orderId.toHexString(), `${e.name}:${e.code}`);
      return "refund_unconfirmed";
    }
    return await fail(e.code);
  }
  if (refund.status === "failed") return await fail("refund_failed");

  const processed = refund.status === "processed";
  const recorded = await recordRefundRequested({
    orderId,
    claimUntil,
    refundId: refund.refundId,
    processed,
    amountPaise,
    now,
  });
  // Our lease expired and another caller took over: it records the same refund.
  if (!recorded) return "busy";
  return processed ? "processed" : "requested";
}
