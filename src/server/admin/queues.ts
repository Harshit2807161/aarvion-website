/**
 * The staff payment queues (Phase D, Task D8): payment mismatches here, the blocked unpaid
 * checks and the blocked refunds below. Money moves only through `executeRefund` and
 * `capturePayment`; this file writes no order itself (every order write is a store function in
 * `orders.ts`, ruling R2) and only audit rows through `appendAudit`. Server only. Logs carry ids
 * and error names, never an amount.
 */
import { ObjectId } from "mongodb";
import { z } from "zod";
import { appendAudit, type AuditEntry } from "../audit.ts";
import { auditKeyExists, countOpenMismatchGroups, listOpenMismatchGroups } from "../audit-read.ts";
import { withTransaction } from "../db/transaction.ts";
import { getDeps } from "../deps.ts";
import { isPaid } from "../payments/paid.ts";
import {
  applyTransition,
  clearPaymentCheckBlock,
  findOrderByNumber,
  getOrderNumbers,
  setRefundedExternally,
  unblockRefund,
  type OrderDoc,
} from "../orders/orders.ts";
import {
  capturePayment,
  recordListedPaymentMismatch,
  type CaptureOutcome,
} from "../orders/payment.ts";
import { executeRefund, type RefundOutcome } from "../orders/refunds.ts";
import type { TransitionErrorCode } from "../orders/status.ts";
import { GatewayError, type GatewayPayment } from "../providers/types.ts";
import { log } from "../log.ts";
import type { StaffContext } from "./guard.ts";

const objectIdHex = z.string().regex(/^[0-9a-f]{24}$/);

// --- Payment mismatches ------------------------------------------------------------------------

export type MismatchReason = "order" | "amount" | "refunded" | "state";
/** One captured payment `capturePayment` could not apply, still waiting for staff. */
export type MismatchRow = {
  orderNumber: string;
  orderId: string;
  paymentId: string;
  reason: MismatchReason;
  source: string;
  amountPaise: number;
  expectedPaise: number;
  at: Date;
};

const MISMATCH = "payment.mismatch" satisfies AuditEntry["action"];
const RESOLVED = "payment.mismatch_resolved" satisfies AuditEntry["action"];
/** The most rows one list returns; `truncated` says there were more. */
const MISMATCH_LIST_MAX = 500;

/**
 * Open mismatches, oldest first: the `payment.mismatch` rows (one per order and payment, by their
 * dedupe key) less those with a `payment.mismatch_resolved` row of the same order (`target.id`)
 * and `meta.paymentId` (`audit-read.ts`, one aggregate on the `action_at` index). At most
 * `MISMATCH_LIST_MAX` rows; `truncated` is true when more are open. The list and the dashboard's
 * count read the same groups, so they agree.
 */
export async function listOpenMismatches(): Promise<{ rows: MismatchRow[]; truncated: boolean }> {
  const groups = await listOpenMismatchGroups(MISMATCH_LIST_MAX + 1);
  const page = groups.slice(0, MISMATCH_LIST_MAX);
  const numbers = await getOrderNumbers(page.map((g) => new ObjectId(g._id.orderId)));
  const rows = page.map((g) => ({
    orderNumber: numbers.get(g._id.orderId) ?? g._id.orderId,
    orderId: g._id.orderId,
    paymentId: g._id.paymentId,
    reason: g.meta.reason as MismatchReason,
    source: g.meta.source ?? "",
    amountPaise: g.meta.amountPaise,
    expectedPaise: g.meta.expectedPaise,
    at: g.at,
  }));
  return { rows, truncated: groups.length > MISMATCH_LIST_MAX };
}

/** How many mismatches are open (the dashboard's `queues.mismatches`). */
export const countOpenMismatches = countOpenMismatchGroups;

export const ResolveMismatchBody = z.strictObject({
  orderId: objectIdHex,
  paymentId: z.string().regex(/^pay_[A-Za-z0-9_-]{1,60}$/),
  resolution: z.enum(["refunded_in_dashboard", "no_refund_needed"]),
  why: z.enum(["duplicate_report", "test_payment", "other"]).optional(),
});
export type ResolveMismatchBody = z.infer<typeof ResolveMismatchBody>;

export type ResolveMismatchError =
  | "not_found"
  | "not_refunded_at_gateway"
  | "gateway_unavailable"
  | "already_resolved"
  | "forbidden"
  | "why_required";

/**
 * Closes one open mismatch, after staff dealt with the duplicate or odd payment outside the app:
 *
 * 1. `no_refund_needed` is an admin's (`forbidden` otherwise, a role check recorded as an
 *    exception to "routes check capabilities", ruling R17) and needs `why` (`why_required`);
 * 2. the open `payment.mismatch` row of this order and payment must exist (`not_found`); one
 *    already resolved is `already_resolved`;
 * 3. `refunded_in_dashboard` asks the gateway afresh (`fetchPayment`): the payment must show
 *    its whole amount refunded, else `not_refunded_at_gateway`; any gateway error is
 *    `gateway_unavailable` and nothing is written;
 * 4. one `payment.mismatch_resolved` row (actor, resolution, `why`), keyed
 *    `payment.mismatch_resolved:<orderId>:<paymentId>` so a repeat or a race is
 *    `already_resolved`. The row is the only write, so it is made outside a transaction, as a
 *    dedupe key needs.
 *
 * Nothing here moves money: staff refund in the gateway's dashboard first.
 */
export async function resolveMismatch(i: {
  body: ResolveMismatchBody;
  staff: StaffContext;
  now: Date;
}): Promise<{ ok: true } | { ok: false; error: ResolveMismatchError }> {
  const { body, staff, now } = i;
  const { orderId, paymentId, resolution, why } = body;
  if (resolution === "no_refund_needed") {
    if (staff.role !== "admin") return { ok: false, error: "forbidden" };
    if (why === undefined) return { ok: false, error: "why_required" };
  }
  const keyOf = (action: string) => `${action}:${orderId}:${paymentId}`;
  if (!(await auditKeyExists(keyOf(MISMATCH)))) {
    return { ok: false, error: "not_found" };
  }
  const resolvedKey = keyOf(RESOLVED);
  if (await auditKeyExists(resolvedKey)) {
    return { ok: false, error: "already_resolved" };
  }
  if (resolution === "refunded_in_dashboard") {
    try {
      const payment = await getDeps().payments.fetchPayment(paymentId);
      if (payment.amountRefundedPaise < payment.amountPaise) {
        return { ok: false, error: "not_refunded_at_gateway" };
      }
    } catch (e) {
      if (!(e instanceof GatewayError)) throw e;
      log.error("mismatch resolve", e, { orderId, paymentId });
      return { ok: false, error: "gateway_unavailable" };
    }
  }
  const written = await appendAudit({
    at: now,
    action: RESOLVED,
    actor: staff.actor,
    target: { type: "order", id: orderId },
    meta: { paymentId, resolution, ...(why === undefined ? {} : { why }) },
    dedupeKey: resolvedKey,
  });
  return written ? { ok: true } : { ok: false, error: "already_resolved" };
}

// --- Blocked unpaid checks ---------------------------------------------------------------------

const expectedRev = z.int().min(0);

/** What staff do with an unpaid order the cron stopped checking (`payment.checkBlocked`). */
export const PaymentCheckBody = z.strictObject({
  action: z.enum(["recheck", "cancel_unpaid"]),
  expectedRev,
});
export type PaymentCheckBody = z.infer<typeof PaymentCheckBody>;

export type QueueError =
  | TransitionErrorCode
  | "not_found"
  | "stale"
  | "conflict"
  | "not_blocked"
  | "gateway_unavailable"
  | "payment_captured";

export type PaymentCheckResult =
  | { ok: true; outcome: CaptureOutcome | "released" | "cancelled"; order: OrderDoc }
  | { ok: false; error: QueueError; order?: OrderDoc };

/** A conditional write missed: the fresh order says whether it moved (`stale`) or not (`conflict`). */
async function lost(read: OrderDoc): Promise<{ ok: false; error: QueueError; order?: OrderDoc }> {
  const fresh = await findOrderByNumber(read.number);
  if (!fresh) return { ok: false, error: "not_found" };
  return { ok: false, error: fresh.rev === read.rev ? "conflict" : "stale", order: fresh };
}

/**
 * The captured payments of the order's gateway order, the one that pays it first, then oldest
 * first (the cron reports them in that order too). An unknown gateway order, or none stored,
 * holds no payment. Any other gateway error is thrown as a `GatewayError`.
 */
async function capturedPayments(order: OrderDoc): Promise<GatewayPayment[]> {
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
 * Staff act on a prepaid `pending_payment` order the cron blocked (`checkBlocked`), as the screen
 * last saw it (`body.expectedRev`: a different `rev` is `stale` with the fresh order, and an order
 * that is not blocked is `not_blocked`, before anything is read from the gateway or written):
 *
 * - `recheck` asks the gateway for the order's payments (`gateway_unavailable` on any gateway
 *   error, nothing written; an unknown gateway order holds none) and reports EVERY captured one to
 *   `capturePayment` as source `staff` (the one that pays the order first, as the cron does): the
 *   first places the order and unblocks it in the same write (its `payment.paid` row names the
 *   staff member), and each further one is recorded as a `payment.mismatch` row (`state`), so a
 *   duplicate is never lost. The outcome is `placed` if any placed it, else `already`,
 *   `refunding` or `mismatch` (another amount, a partial refund: the order stays blocked and the
 *   payment is in the mismatch queue). With no captured payment, the block is released
 *   (`clearPaymentCheckBlock`) and the cron checks the order again.
 * - `cancel_unpaid` asks the gateway first, the same way: a captured payment is refused
 *   (`payment_captured`: use "check again", which applies it), a gateway error is
 *   `gateway_unavailable` and nothing is cancelled. Only then `applyTransition` (by staff, reason
 *   `payment_not_completed`) with a `payment.check_resolved` row in one transaction. A payment
 *   captured after that check lands on a cancelled order, and the webhook, checkout callback or
 *   the cron's sweep of unpaid cancels refunds it (`setLatePaymentRefund`).
 */
export async function resolvePaymentCheck(i: {
  number: string;
  body: PaymentCheckBody;
  staff: StaffContext;
  now: Date;
}): Promise<PaymentCheckResult> {
  const { body, staff, now } = i;
  const order = await findOrderByNumber(i.number);
  if (!order) return { ok: false, error: "not_found" };
  if (order.rev !== body.expectedRev) return { ok: false, error: "stale", order };
  if (order.status !== "pending_payment" || order.payment.checkBlocked !== true) {
    return { ok: false, error: "not_blocked", order };
  }
  const orderId = order._id.toHexString();

  let captured: GatewayPayment[];
  try {
    captured = await capturedPayments(order);
  } catch (e) {
    if (!(e instanceof GatewayError)) throw e;
    log.error("payment check", e, { orderId });
    return { ok: false, error: "gateway_unavailable" };
  }

  if (body.action === "cancel_unpaid") {
    if (captured.length > 0) return { ok: false, error: "payment_captured", order };
    const res = await withTransaction(async (session) => {
      const r = await applyTransition({
        order,
        event: { type: "cancel", reason: "payment_not_completed" },
        by: "staff",
        actor: staff.actor,
        now,
        session,
      });
      if (r.ok) {
        await appendAudit(
          {
            at: now,
            action: "payment.check_resolved",
            actor: staff.actor,
            target: { type: "order", id: orderId },
            meta: { action: "cancelled" },
          },
          { session },
        );
      }
      return r;
    });
    if (res.ok) return { ok: true, outcome: "cancelled", order: res.order };
    if (res.error === "conflict") return lost(order);
    return { ok: false, error: res.error, order };
  }

  const outcomes: CaptureOutcome[] = [];
  for (const [n, payment] of captured.entries()) {
    try {
      outcomes.push(
        await capturePayment({
          order,
          paymentId: payment.id,
          source: "staff",
          actor: staff.actor,
          now,
        }),
      );
    } catch (e) {
      if (!(e instanceof GatewayError)) throw e;
      log.error("payment recheck", e, { orderId });
      // Nothing placed the order yet: nothing is lost by asking again. A payment that became a
      // refund (a concurrent cancel) is as final as a placed one.
      if (!outcomes.some((o) => o === "placed" || o === "already" || o === "refunding")) {
        return { ok: false, error: "gateway_unavailable" };
      }
      // The order is placed or cancelled and no later check will list it again (it is no longer blocked or
      // pending), so every payment left is recorded now, from the listing, as the cron would.
      for (const left of captured.slice(n)) {
        await recordListedPaymentMismatch({ order, payment: left, source: "staff", now });
      }
      break;
    }
  }
  const outcome = (["placed", "already", "refunding", "mismatch"] as const).find((o) =>
    outcomes.includes(o),
  );
  if (outcome) {
    const fresh = (await findOrderByNumber(order.number)) ?? order;
    return { ok: true, outcome, order: fresh };
  }
  const released = await clearPaymentCheckBlock({
    orderId: order._id,
    rev: order.rev,
    now,
    actor: staff.actor,
  });
  return released ? { ok: true, outcome: "released", order: released } : lost(order);
}

// --- Blocked refunds ---------------------------------------------------------------------------

export const RefundActionBody = z.strictObject({
  action: z.enum(["retry", "mark_refunded"]),
  refundId: z
    .string()
    .regex(/^rfnd_[A-Za-z0-9_-]{1,60}$/)
    .optional(),
  expectedRev,
});
export type RefundActionBody = z.infer<typeof RefundActionBody>;

export type RefundActionError =
  | QueueError
  | "not_retryable"
  | "not_markable"
  | "refund_id_required"
  | "not_refunded_at_gateway"
  | "refund_not_found"
  | "refund_not_processed";

export type RefundActionResult =
  | { ok: true; order: OrderDoc; refund: RefundOutcome | null }
  | { ok: false; error: RefundActionError; order?: OrderDoc };

/**
 * Staff act on an order whose refund the system blocked (`payment.refund.blocked`), as the screen
 * last saw it (a different `rev` is `stale` with the fresh order; no block is `not_blocked`):
 *
 * - `retry` is for a block that may clear, `rejected` and `payments_disabled`; `already_refunded`
 *   and `amount_mismatch` are `not_retryable` (a second request could refund twice). It lifts the
 *   block (`unblockRefund`, with a `refund.retry` row), then `executeRefund` takes it from there
 *   (the lease, the amount check and the receipt that makes it at-most-once); its outcome is
 *   `refund`. A throw is logged by name and answered `refund: "failed"`: the refund is due again
 *   and the cron finishes it.
 * - `mark_refunded` records a refund staff made in the gateway dashboard. It is for
 *   `already_refunded` and `amount_mismatch` (`not_markable` otherwise) and needs the `refundId`
 *   they saw there (`refund_id_required`); the gateway must show the payment refunded for the
 *   whole captured amount (`not_refunded_at_gateway`; `gateway_unavailable` on a gateway error),
 *   and the refund id staff entered must be a refund of this payment that the gateway reports
 *   `processed` (`fetchRefund`: `refund_not_found`, `refund_not_processed`); only then does
 *   `setRefundedExternally` write it, recording the amount the gateway reports refunded.
 */
export async function resolveBlockedRefund(i: {
  number: string;
  body: RefundActionBody;
  staff: StaffContext;
  now: Date;
}): Promise<RefundActionResult> {
  const { body, staff, now } = i;
  const order = await findOrderByNumber(i.number);
  if (!order) return { ok: false, error: "not_found" };
  if (order.rev !== body.expectedRev) return { ok: false, error: "stale", order };
  const blocked = order.payment.refund?.blocked ?? null;
  if (blocked === null) return { ok: false, error: "not_blocked", order };
  const orderId = order._id.toHexString();

  if (body.action === "retry") {
    if (blocked === "already_refunded" || blocked === "amount_mismatch") {
      return { ok: false, error: "not_retryable", order };
    }
    const unblocked = await unblockRefund({
      orderId: order._id,
      rev: order.rev,
      now,
      actor: staff.actor,
    });
    if (!unblocked) return lost(order);
    let refund: RefundOutcome;
    try {
      refund = await executeRefund(order._id, now);
    } catch (e) {
      log.error("blocked refund retry", e, { orderId });
      refund = "failed";
    }
    return { ok: true, order: (await findOrderByNumber(order.number)) ?? unblocked, refund };
  }

  if (blocked !== "already_refunded" && blocked !== "amount_mismatch") {
    return { ok: false, error: "not_markable", order };
  }
  if (body.refundId === undefined) return { ok: false, error: "refund_id_required", order };
  const paymentId = order.payment.paymentId;
  if (paymentId === null) return { ok: false, error: "not_markable", order };
  let refundedPaise: number;
  try {
    const gateway = getDeps().payments;
    const payment = await gateway.fetchPayment(paymentId);
    if (payment.amountRefundedPaise < payment.amountPaise) {
      return { ok: false, error: "not_refunded_at_gateway", order };
    }
    refundedPaise = payment.amountRefundedPaise;
    // The id is staff's record of the refund: it must be a real, finished refund of this payment.
    let refund;
    try {
      refund = await gateway.fetchRefund(paymentId, body.refundId);
    } catch (e) {
      if (e instanceof GatewayError && (e.code === "not_found" || e.code === "rejected")) {
        return { ok: false, error: "refund_not_found", order };
      }
      throw e;
    }
    if (refund.status !== "processed") return { ok: false, error: "refund_not_processed", order };
  } catch (e) {
    if (!(e instanceof GatewayError)) throw e;
    log.error("mark refunded", e, { orderId });
    return { ok: false, error: "gateway_unavailable" };
  }
  const done = await setRefundedExternally({
    orderId: order._id,
    rev: order.rev,
    refundId: body.refundId,
    refundedPaise,
    now,
    actor: staff.actor,
  });
  return done ? { ok: true, order: done, refund: null } : lost(order);
}
