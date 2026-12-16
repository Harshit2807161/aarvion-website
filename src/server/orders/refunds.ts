import type { ObjectId } from "mongodb";
import { z } from "zod";
import { getDeps } from "../deps.ts";
import { GatewayError } from "../providers/types.ts";
import {
  blockRefund,
  claimRefund,
  clearFailedRefund,
  recordRefundRequested,
  releaseRefundClaim,
  setRefundProcessed,
  type RefundFailure,
} from "./orders.ts";
import { log } from "../log.ts";

/**
 * Refunds: full refunds only, of a cancelled order, or a delivered one with an approved return,
 * whose payment is `refund_pending`. Money leaves only through `executeRefund`, which holds the order's refund lease
 * (`payment.refund.claimUntil`) while it calls the gateway, so two callers (the cancel, the
 * cron) never both refund. Every order write is a store function in `orders.ts`. Logs carry ids
 * and error names only.
 */

/** How long a refund lease lasts; an expired lease (a crashed run) can be taken over. */
export const REFUND_CLAIM_MS = 300_000;

/** The gateway receipt of an order's refund; the gateway returns an existing refund for it. */
export const refundReceipt = (number: string): string => `rf_${number}`;

/**
 * `failed` will be retried (the lease is back, or expires for an `auth` fault); `blocked` never
 * will be (staff, phase D);
 * `refund_unconfirmed` and `busy` are left to the cron.
 */
export type RefundOutcome =
  "requested" | "processed" | "not_due" | "busy" | "failed" | "blocked" | "refund_unconfirmed";

/**
 * Refunds the order in full, once:
 * 1. Claims the refund lease (`claimRefund`): `not_due` when the order has no due refund (neither
 *    cancelled nor returned with an approval, not `refund_pending`, held, unpaid, blocked or
 *    already requested), `busy` while another caller holds the lease, timed by a fresh `getDeps().now()` (a caller's `now` may be
 *    stale).
 * 2. The amount is the order's stored `totals.payablePaise`, and it must equal the amount the
 *    gateway captured (`fetchPayment`); nothing comes from a caller.
 * 3. Asks the gateway for the refund with receipt `rf_<number>`, and records its answer
 *    (`recordRefundRequested`): `processed` marks the order refunded, `pending` is `requested`
 *    (the webhook or the cron's poll finishes it).
 * 4. A permanent refusal is `blocked` for staff (`blockRefund`) and never retried: a captured
 *    amount that differs from the total (`amount_mismatch`, a `refund.mismatch` row, never
 *    refunded), a lookup or refund call answered `rejected` or `not_found` (`already_refunded`
 *    when the lookup showed the payment fully refunded, else `rejected`), or `payments_disabled`.
 * 5. The lease is given back (`failed`, a `refund.failed` row, so the cron retries) only for an
 *    explicit `failed` answer or an `unavailable` payment lookup, before the POST.
 * 6. `auth` (the gateway refused our keys, a 401 or 403) is a configuration fault: nothing is
 *    blocked or written, the lease is kept until it expires, and the result is `failed`.
 * 7. An `unavailable` from the refund call (a timeout, a network error, a 5xx) is ambiguous: the
 *    POST may have landed, so the lease is kept until it expires and the result is
 *    `refund_unconfirmed`. The next attempt's gateway call first lists the payment's refunds and
 *    adopts a pending or processed one with this receipt, so it never refunds twice. Any other
 *    error is rethrown and the lease expires on its own.
 */
export async function executeRefund(orderId: ObjectId, now: Date): Promise<RefundOutcome> {
  const claim = await claimRefund({ orderId, now: getDeps().now(), leaseMs: REFUND_CLAIM_MS });
  if (!claim.ok) return claim.reason;
  const { order, claimUntil } = claim;
  const paymentId = order.payment.paymentId as string;
  const amountPaise = order.totals.payablePaise;
  const gateway = getDeps().payments;

  const fail = async (reason: RefundFailure): Promise<"failed"> => {
    log.error("refund failed", undefined, { orderId: orderId.toHexString(), reason });
    await releaseRefundClaim({ orderId, claimUntil, amountPaise, reason, now });
    return "failed";
  };
  const block = async (b: Parameters<typeof blockRefund>[0]): Promise<"blocked"> => {
    log.error("refund blocked", undefined, { orderId: orderId.toHexString(), reason: b.reason });
    await blockRefund(b);
    return "blocked";
  };
  // Our keys were refused: a configuration fault, never the payment's. Block nothing and write
  // nothing; the lease expires on its own, and the cron retries once the keys are fixed.
  const misconfigured = (e: GatewayError): "failed" => {
    log.error("refund failed", e, { orderId: orderId.toHexString() });
    return "failed";
  };
  const refused = (code: Exclude<GatewayError["code"], "auth">, alreadyRefunded = false) =>
    block({
      orderId,
      claimUntil,
      amountPaise,
      now,
      code,
      reason:
        code === "payments_disabled"
          ? "payments_disabled"
          : alreadyRefunded
            ? "already_refunded"
            : "rejected",
    });

  // Before the POST, no refund can exist yet: only a transient error is worth a retry.
  let payment;
  try {
    payment = await gateway.fetchPayment(paymentId);
  } catch (e) {
    if (!(e instanceof GatewayError)) throw e;
    if (e.code === "auth") return misconfigured(e);
    return e.code === "unavailable" ? await fail("unavailable") : await refused(e.code);
  }
  if (payment.amountPaise !== amountPaise) {
    // Never refund an amount we cannot explain, and never retry it.
    const capturedPaise = payment.amountPaise;
    return await block({
      orderId,
      claimUntil,
      amountPaise,
      now,
      reason: "amount_mismatch",
      capturedPaise,
    });
  }
  // Refunded in full already (by us, adopted below by receipt, or by hand in the dashboard).
  const alreadyRefunded =
    payment.status === "refunded" || payment.amountRefundedPaise >= payment.amountPaise;

  let refund;
  try {
    refund = await gateway.refund({ paymentId, amountPaise, receipt: refundReceipt(order.number) });
  } catch (e) {
    if (!(e instanceof GatewayError)) throw e;
    if (e.code === "unavailable") {
      // The refund may exist: keep the lease, and let the next attempt adopt it by receipt.
      log.error("refund unconfirmed", e, { orderId: orderId.toHexString() });
      return "refund_unconfirmed";
    }
    if (e.code === "auth") return misconfigured(e);
    return await refused(e.code, alreadyRefunded);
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

/** A gateway refund event's ids (webhook or poll), matched to the gateway's id patterns. */
const RefundEvent = z.strictObject({
  paymentId: z.string().regex(/^pay_[A-Za-z0-9_-]{1,60}$/),
  refundId: z.string().regex(/^rfnd_[A-Za-z0-9_-]{1,60}$/),
  now: z.date(),
});
type RefundEvent = z.infer<typeof RefundEvent>;

/**
 * The gateway processed refund `refundId`: the order becomes `refunded`, with one
 * `refund.processed` row. False (nothing written) unless it is the order's pending refund, so a
 * replayed event is harmless.
 */
export async function markRefundProcessed(i: RefundEvent): Promise<boolean> {
  return setRefundProcessed(RefundEvent.parse(i));
}

/**
 * The gateway failed refund `refundId`: the order stays `refund_pending` with no refund id (and a
 * `refund.failed` row), so the cron's next `executeRefund` asks again (the Razorpay adapter retries as `rf_<number>_2`).
 * False unless it is the order's pending refund.
 */
export async function releaseFailedRefund(i: RefundEvent): Promise<boolean> {
  return clearFailedRefund(RefundEvent.parse(i));
}
