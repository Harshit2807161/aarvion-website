import { z } from "zod";
import { appendAudit, type AuditEntry } from "../audit.ts";
import type { UserDoc } from "../auth/users.ts";
import { clearCart } from "../cart/carts.ts";
import { withTransaction } from "../db/transaction.ts";
import { getDeps } from "../deps.ts";
import { isPaid } from "../payments/paid.ts";
import { GatewayError, type GatewayPayment } from "../providers/types.ts";
import {
  applyTransition,
  findOrderForUser,
  setLatePaymentRefund,
  type OrderDoc,
} from "./orders.ts";
import { executeRefund } from "./refunds.ts";
import { log } from "../log.ts";

/**
 * Payment capture (O10): the one path that marks a prepaid order paid, shared by the checkout
 * callback (`POST /api/payments/verify`), the webhook (O12) and the cron (O13). The amount and
 * status always come from a fresh `fetchPayment`, never from a request body, and only `isPaid()`
 * counts as paid. Every order write is a store function (`orders.ts`); logs carry ids only.
 */

/** `staff` is a staff member's "check again" on a blocked unpaid order (D8); it carries an `actor`. */
/**
 * Who reported a capture. `customer_cancel` and `placement` are the gateway check before a
 * customer's cancel or a supersede of a blocked unpaid order (`checkBeforeCancel`), `rx_rejected`
 * the same check before a rejected prescription cancels one.
 */
export type CaptureSource =
  "checkout" | "webhook" | "reconcile" | "staff" | "customer_cancel" | "placement" | "rx_rejected";
export type CaptureOutcome = "placed" | "already" | "refunding" | "mismatch" | "not_captured";

const SYSTEM: AuditEntry["actor"] = { type: "system" };

/** Why a captured payment was not applied, for staff (phase D). */
type MismatchReason = "order" | "amount" | "refunded" | "state";

async function recordMismatch(
  order: OrderDoc,
  payment: GatewayPayment,
  source: CaptureSource,
  reason: MismatchReason,
  now: Date,
): Promise<"mismatch"> {
  const orderId = order._id.toHexString();
  // One row per (order, payment): the checkout, its retries, both webhook events and every cron
  // run report the same payment, and a repeat must not add rows.
  const written = await appendAudit({
    at: now,
    action: "payment.mismatch",
    actor: SYSTEM,
    target: { type: "order", id: orderId },
    meta: {
      source,
      reason,
      paymentId: payment.id,
      amountPaise: payment.amountPaise,
      expectedPaise: order.totals.payablePaise,
    },
    dedupeKey: `payment.mismatch:${orderId}:${payment.id}`,
  });
  if (written) log.error("payment mismatch", undefined, { orderId, reason });
  return "mismatch";
}

/**
 * Records a captured payment that was listed but not applied, from the data the listing returned:
 * one `payment.mismatch` row with the same shape and dedupe key as `capturePayment` writes, so a
 * later report adds none. The reason is derived as `capturePayment` does: another gateway order
 * (`order`), another amount (`amount`), a partial refund (`refunded`), else the order already
 * holds a payment (`state`). For a staff "check again" whose gateway call failed between two
 * payments, once the order is placed (D8).
 */
export async function recordListedPaymentMismatch(i: {
  order: OrderDoc;
  payment: GatewayPayment;
  source: CaptureSource;
  now: Date;
}): Promise<void> {
  const { order, payment } = i;
  const reason: MismatchReason =
    payment.orderId !== order.payment.gatewayOrderId
      ? "order"
      : isPaid(payment, order.totals.payablePaise)
        ? "state"
        : payment.amountPaise !== order.totals.payablePaise
          ? "amount"
          : "refunded";
  await recordMismatch(order, payment, i.source, reason, i.now);
}

/**
 * Applies gateway payment `paymentId` to `order`, at most once however many callers report it:
 *
 * 1. The order is read again; one already holding this payment is `already` (nothing fetched or
 *    written).
 * 2. `fetchPayment`: a payment the gateway does not know (`not_found`, `rejected`) or one that is
 *    not `captured` (created, authorized, failed, refunded) is `not_captured`. Any other gateway
 *    error is rethrown (the caller answers 503; the webhook and cron retry).
 * 3. A captured payment of another gateway order, of another amount or partly refunded (anything
 *    `isPaid()` refuses) is `mismatch`: one `payment.mismatch` row per (order, payment), naming
 *    the payment (deduped, so repeated reports add none), nothing else written, the order left
 *    for staff.
 * 4. By the order's state, re-read after a lost race:
 *    - `pending_payment`: placed (`markPaid`) → `placed`; on a rejected Rx the same transaction
 *      cancels it, and its refund runs at once like the next case → `refunding`;
 *    - `cancelled` with no payment (the customer or the cron cancelled while the payment was in
 *      flight, Review Focus 3): the payment is recorded and its refund made due in one
 *      conditional write (`setLatePaymentRefund`), then refunded at once (`executeRefund`) →
 *      `refunding`; the order stays cancelled;
 *    - already holding this payment → `already` (a repeat, or the loser of a race);
 *    - anything else (another payment already applied, a state past payment) → `mismatch` for
 *      staff.
 *
 * Idempotency rests on the store's conditions (`applyTransition`'s `{ status, rev }`, the late
 * refund's `paymentId: null`), never on a read-then-write here.
 */
export async function capturePayment(i: {
  order: OrderDoc;
  paymentId: string;
  source: CaptureSource;
  now: Date;
  /** Who captured it, for the `payment.paid` row; required for `staff`, else the system. */
  actor?: AuditEntry["actor"];
}): Promise<CaptureOutcome> {
  const { paymentId, source, now } = i;
  const actor = i.actor ?? SYSTEM;
  if (source === "staff" && actor.type !== "user") {
    throw new Error("capturePayment: a staff capture needs the staff actor");
  }
  // Read again: a caller's copy may predate a capture or a cancel by another caller.
  const order = (await findOrderForUser(i.order.number, i.order.userId)) ?? i.order;
  if (order.payment.paymentId === paymentId) return "already";

  let payment: GatewayPayment;
  try {
    payment = await getDeps().payments.fetchPayment(paymentId);
  } catch (e) {
    if (e instanceof GatewayError && (e.code === "not_found" || e.code === "rejected")) {
      return "not_captured";
    }
    throw e;
  }
  if (payment.status !== "captured") return "not_captured";
  if (payment.orderId !== order.payment.gatewayOrderId) {
    return recordMismatch(order, payment, source, "order", now);
  }
  if (!isPaid(payment, order.totals.payablePaise)) {
    const reason = payment.amountPaise !== order.totals.payablePaise ? "amount" : "refunded";
    return recordMismatch(order, payment, source, reason, now);
  }

  // A lost race re-reads the order and decides again; three rounds cover every interleaving of
  // the callers that report one payment (checkout, webhook, cron).
  let current: OrderDoc | null = order;
  for (let round = 0; round < 3 && current; round++) {
    if (current.payment.paymentId === paymentId) return "already";
    if (current.status === "pending_payment") {
      const paid = await markPaid(current, paymentId, payment, source, actor, now);
      if (paid === "cancelled") await refundNow(current._id, now);
      if (paid) return paid === "cancelled" ? "refunding" : "placed";
    } else if (current.status === "cancelled" && current.payment.paymentId === null) {
      const amountPaise = payment.amountPaise;
      const orderId = current._id;
      if (await setLatePaymentRefund({ orderId, paymentId, source, amountPaise, now })) {
        await refundNow(orderId, now);
        return "refunding";
      }
    } else {
      return recordMismatch(current, payment, source, "state", now);
    }
    current = await findOrderForUser(order.number, order.userId);
  }
  if (current?.payment.paymentId === paymentId) return "already";
  throw new Error("capturePayment: the order kept changing");
}

/**
 * Refunds a payment that landed on a cancelled order. The payment and its due refund are
 * committed: from here every failure is the cron's. Any outcome but `requested` or `processed`
 * (busy, unconfirmed, failed) is left to it, `blocked` is final for staff, and a thrown error is
 * logged by name, never answered 500.
 */
async function refundNow(orderId: OrderDoc["_id"], now: Date): Promise<void> {
  try {
    const outcome = await executeRefund(orderId, now);
    log.info("late payment refund", { orderId: orderId.toHexString(), outcome });
  } catch (e) {
    log.error("late payment refund", e, { orderId: orderId.toHexString() });
  }
}

/**
 * `pending_payment → placed` in one transaction: the `payment_captured` transition (the store
 * sets `paid`, the payment id and `paidAt`), the cart cleared only while its `rev` is still the
 * order's `cartRev` (a cart edited during payment is kept; a miss is fine), and the
 * `payment.paid` row (meta: `source`, amount; actor: the staff member for a `staff` capture, else the
 * system). An order the cron had blocked for staff (`checkBlocked`) is unblocked by the same write. False on a `conflict` (the order changed since it
 * was read: re-read and decide again); nothing is written then. A caller session's results are
 * valid only after this commit, which `withTransaction` returns from. On a rejected Rx the
 * transition cancels the order in the same write set: `cancelled`, the cart kept so the customer
 * can order again, and the caller refunds after the commit.
 */
async function markPaid(
  order: OrderDoc,
  paymentId: string,
  payment: GatewayPayment,
  source: CaptureSource,
  actor: AuditEntry["actor"],
  now: Date,
): Promise<"placed" | "cancelled" | false> {
  return withTransaction(async (session) => {
    const res = await applyTransition({
      order,
      event: { type: "payment_captured", paymentId, paidAt: now },
      by: "system",
      actor: SYSTEM,
      now,
      session,
    });
    if (!res.ok) {
      if (res.error === "conflict") return false;
      throw new Error(`capturePayment: ${res.error}`);
    }
    const cancelled = res.order.status === "cancelled";
    if (!cancelled) await clearCart(order.userId, order.cartRev, now, session);
    await appendAudit(
      {
        at: now,
        action: "payment.paid",
        actor,
        target: { type: "order", id: order._id.toHexString() },
        meta: { source, amountPaise: payment.amountPaise },
      },
      { session },
    );
    return cancelled ? "cancelled" : "placed";
  });
}

const id64 = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** The checkout callback's body: Razorpay's three fields plus our order number. */
export const VerifyBody = z.strictObject({
  number: z.string().regex(/^AAR-\d{4}-\d{5,}$/),
  gatewayOrderId: id64,
  paymentId: id64,
  signature: z.string().regex(/^[0-9a-f]{64}$/),
});
export type VerifyBody = z.infer<typeof VerifyBody>;

export type VerifyError =
  | "not_found"
  | "bad_signature"
  | "payment_not_captured"
  | "payment_mismatch"
  | "online_payments_disabled"
  | "gateway_unavailable";

/**
 * The browser checkout's success callback. The order must be the user's own (`not_found`, the
 * same answer as no order); the body's gateway order id must be the order's and the signature
 * the gateway's over `<gatewayOrderId>|<paymentId>` (compared timing-safe after a lowercase hex
 * check inside the gateway), else `bad_signature`. A valid signature only triggers
 * `capturePayment`, which fetches the payment afresh: nothing else in the body is trusted. A
 * gateway that cannot be reached is `gateway_unavailable` (the client retries; the webhook and
 * the cron capture it meanwhile); a switched-off one (`payments_disabled`) is
 * `online_payments_disabled`, which a retry will not change. `placed`, `already` and `refunding`
 * return the order as it now is.
 */
export async function verifyCheckoutPayment(i: {
  user: UserDoc;
  body: VerifyBody;
  now: Date;
}): Promise<{ ok: true; order: OrderDoc } | { ok: false; error: VerifyError }> {
  const body = VerifyBody.parse(i.body);
  const order = await findOrderForUser(body.number, i.user._id);
  if (!order) return { ok: false, error: "not_found" };
  const { gatewayOrderId, paymentId, signature } = body;
  if (
    gatewayOrderId !== order.payment.gatewayOrderId ||
    !getDeps().payments.verifyPaymentSignature({ orderId: gatewayOrderId, paymentId, signature })
  ) {
    return { ok: false, error: "bad_signature" };
  }
  let outcome: CaptureOutcome;
  try {
    outcome = await capturePayment({ order, paymentId, source: "checkout", now: i.now });
  } catch (e) {
    if (!(e instanceof GatewayError)) throw e;
    // A switched-off gateway will not come back on a retry; an unreachable one may.
    if (e.code === "payments_disabled") return { ok: false, error: "online_payments_disabled" };
    return { ok: false, error: "gateway_unavailable" };
  }
  if (outcome === "not_captured") return { ok: false, error: "payment_not_captured" };
  if (outcome === "mismatch") return { ok: false, error: "payment_mismatch" };
  return { ok: true, order: (await findOrderForUser(body.number, i.user._id)) ?? order };
}

/**
 * The captured payments of the order's gateway order, the one that pays it first, then oldest
 * first (the cron reports them in that order too). An unknown gateway order, or none stored,
 * holds no payment. Any other gateway error is thrown as a `GatewayError`.
 */
export async function capturedPayments(order: OrderDoc): Promise<GatewayPayment[]> {
  const gatewayOrderId = order.payment.gatewayOrderId;
  if (!gatewayOrderId) return [];
  let payments: GatewayPayment[];
  try {
    payments = await getDeps().payments.fetchOrderPayments(gatewayOrderId);
  } catch (e) {
    if (e instanceof GatewayError && e.code === "not_found") return [];
    throw e;
  }
  const captured = payments.filter((p) => p.status === "captured");
  const payable = order.totals.payablePaise;
  return [
    ...captured.filter((p) => isPaid(p, payable)),
    ...captured.filter((p) => !isPaid(p, payable)),
  ];
}

/**
 * What a cancel by the customer, the system's supersede or a rejected prescription may do after
 * `checkBeforeCancel`: `clear` (cancel), `paid` (a payment placed the order: read it again),
 * `cancelled` (the order is already cancelled and its payment is being refunded), `mismatch` (a
 * captured payment the order cannot take, now in the staff mismatch queue: do not cancel) or
 * `unavailable`.
 */
export type CancelCheck = "clear" | "paid" | "cancelled" | "mismatch" | "unavailable";

/**
 * Asks the gateway before an unpaid order whose payment checks the cron stopped (`checkBlocked`)
 * is cancelled by anyone but staff's "Cancel unpaid" (which runs the same check): the customer's
 * own cancel, the supersede of an earlier placement of the same cart and a rejected prescription. Such an order is blocked
 * because the gateway kept failing for it, so a cancel that asks nothing could leave a captured
 * payment behind, unrefunded, with no mismatch row.
 *
 * - Any other order is `clear` at once: no gateway call. A rejected prescription (`rx_rejected`)
 *   asks about every unpaid order that has a gateway order, so a lost webhook is caught too.
 * - With no captured payment the cancel may go ahead: `clear`.
 * - Each captured payment is applied as the cron would (`capturePayment`, with `source` naming
 *   who asked): the one that pays the order places it (`paid`), the rest become mismatch rows. If
 *   none paid it but one was captured (another amount, partly refunded), the order stays unpaid and
 *   blocked with a mismatch row for staff: `mismatch`. If the gateway fails after something was applied, every payment left is
 *   recorded from the listing (as staff's check again does).
 * - A gateway error before anything was applied: `unavailable`, nothing written, never cancel blind.
 */
export async function checkBeforeCancel(
  order: OrderDoc,
  now: Date,
  source: "customer_cancel" | "placement" | "rx_rejected",
): Promise<CancelCheck> {
  // A rejection is final and may come long before the cron's check, so it always asks.
  const asks = source === "rx_rejected" ? order.payment.gatewayOrderId !== null : false;
  if (order.status !== "pending_payment" || !(asks || order.payment.checkBlocked === true)) {
    return "clear";
  }
  const orderId = order._id.toHexString();
  let captured: GatewayPayment[];
  try {
    captured = await capturedPayments(order);
  } catch (e) {
    if (!(e instanceof GatewayError)) throw e;
    log.error("cancel payment check", e, { orderId });
    return "unavailable";
  }
  if (captured.length === 0) return "clear";
  const outcomes: CaptureOutcome[] = [];
  const applied = () => outcomes.some((o) => o !== "not_captured");
  for (const [n, payment] of captured.entries()) {
    try {
      outcomes.push(await capturePayment({ order, paymentId: payment.id, source, now }));
    } catch (e) {
      if (!(e instanceof GatewayError)) throw e;
      log.error("cancel payment capture", e, { orderId });
      if (!applied()) return "unavailable";
      for (const left of captured.slice(n)) {
        await recordListedPaymentMismatch({ order, payment: left, source, now });
      }
      break;
    }
  }
  if (outcomes.some((o) => o === "placed" || o === "already")) return "paid";
  if (outcomes.includes("refunding")) return "cancelled";
  return applied() ? "mismatch" : "clear";
}
