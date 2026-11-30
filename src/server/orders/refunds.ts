import type { ObjectId } from "mongodb";
import { getDeps } from "../deps.ts";
import { claimRefund, recordRefundRequested } from "./orders.ts";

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

export type RefundOutcome = "requested" | "processed" | "not_due" | "busy" | "failed";

/**
 * Refunds the order in full, once:
 * 1. Claims the refund lease (`claimRefund`): `not_due` when the order has no due refund (not
 *    cancelled, not `refund_pending`, held, unpaid or already requested), `busy` while another
 *    caller holds the lease, timed by a fresh `getDeps().now()` (a caller's `now` may be stale).
 * 2. The amount is the order's stored `totals.payablePaise`; nothing comes from a caller.
 * 3. Asks the gateway for the refund with receipt `rf_<number>`, and records its answer
 *    (`recordRefundRequested`): `processed` marks the order refunded, `pending` is `requested`
 *    (the webhook or the cron's poll finishes it).
 * 4. A `failed` answer records nothing and is `failed`; an error is rethrown. Either way the
 *    order stays due and the lease expires on its own, so a later call retries.
 */
export async function executeRefund(orderId: ObjectId, now: Date): Promise<RefundOutcome> {
  const claim = await claimRefund({ orderId, now: getDeps().now(), leaseMs: REFUND_CLAIM_MS });
  if (!claim.ok) return claim.reason;
  const { order, claimUntil } = claim;
  const paymentId = order.payment.paymentId as string;
  const amountPaise = order.totals.payablePaise;
  const gateway = getDeps().payments;

  const refund = await gateway.refund({
    paymentId,
    amountPaise,
    receipt: refundReceipt(order.number),
  });
  if (refund.status === "failed") return "failed";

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
