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
import { aggregateAudit, auditKeyExists } from "../audit-read.ts";
import { withTransaction } from "../db/transaction.ts";
import { getDeps } from "../deps.ts";
import { isPaid } from "../payments/paid.ts";
import {
  applyTransition,
  clearPaymentCheckBlock,
  findOrderByNumber,
  getOrderNumbers,
  type OrderDoc,
} from "../orders/orders.ts";
import { capturePayment, type CaptureOutcome } from "../orders/payment.ts";
import type { TransitionErrorCode } from "../orders/status.ts";
import { GatewayError } from "../providers/types.ts";
import { log } from "../log.ts";
import type { StaffContext } from "./guard.ts";

const objectIdHex = z.string().regex(/^[0-9a-f]{24}$/);

// --- Payment mismatches ------------------------------------------------------------------------

export type MismatchReason = "order" | "amount" | "refunded" | "state";
const REASONS: readonly string[] = [
  "order",
  "amount",
  "refunded",
  "state",
] satisfies MismatchReason[];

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
/** The most rows one list returns; the dashboard count is not capped. */
const MISMATCH_LIST_MAX = 500;

/**
 * Open mismatches, oldest first: the `payment.mismatch` rows (one per order and payment, by their
 * dedupe key) less those with a `payment.mismatch_resolved` row of the same order (`target.id`)
 * and `meta.paymentId`. One aggregate on the `action_at` index.
 */
function openMismatches(extra: Record<string, unknown>[]) {
  return [
    { $match: { action: { $in: [MISMATCH, RESOLVED] } } },
    {
      $group: {
        _id: { orderId: "$target.id", paymentId: "$meta.paymentId" },
        resolved: { $max: { $cond: [{ $eq: ["$action", RESOLVED] }, 1, 0] } },
        mismatch: {
          $push: { $cond: [{ $eq: ["$action", MISMATCH] }, { at: "$at", meta: "$meta" }, null] },
        },
      },
    },
    { $match: { resolved: 0 } },
    ...extra,
  ];
}

type Grouped = {
  _id: { orderId: string; paymentId: string };
  mismatch: ({ at: Date; meta: Record<string, string | number> } | null)[];
};

export async function listOpenMismatches(): Promise<MismatchRow[]> {
  const grouped = await aggregateAudit<Grouped>(openMismatches([]));
  const found = grouped.flatMap((g) => {
    const m = g.mismatch.find((x) => x !== null);
    const { orderId, paymentId } = g._id;
    if (!m || !ObjectId.isValid(orderId) || typeof paymentId !== "string") return [];
    const { reason, source, amountPaise, expectedPaise } = m.meta;
    if (typeof reason !== "string" || !REASONS.includes(reason)) return [];
    if (typeof amountPaise !== "number" || typeof expectedPaise !== "number") return [];
    return [
      {
        orderId,
        paymentId,
        reason: reason as MismatchReason,
        source: String(source),
        amountPaise,
        expectedPaise,
        at: m.at,
      },
    ];
  });
  found.sort((a, b) => a.at.getTime() - b.at.getTime() || a.paymentId.localeCompare(b.paymentId));
  const rows = found.slice(0, MISMATCH_LIST_MAX);
  const numbers = await getOrderNumbers(rows.map((r) => new ObjectId(r.orderId)));
  return rows.map((r) => ({ orderNumber: numbers.get(r.orderId) ?? r.orderId, ...r }));
}

/** How many mismatches are open (the dashboard's `queues.mismatches`). */
export async function countOpenMismatches(): Promise<number> {
  const [row] = await aggregateAudit<{ n: number }>(openMismatches([{ $count: "n" }]));
  return row?.n ?? 0;
}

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
  TransitionErrorCode | "not_found" | "stale" | "conflict" | "not_blocked" | "gateway_unavailable";

export type PaymentCheckResult =
  | { ok: true; outcome: CaptureOutcome | "released" | "cancelled"; order: OrderDoc }
  | { ok: false; error: QueueError; order?: OrderDoc };

/** A conditional write missed: the fresh order says whether it moved (`stale`) or not (`conflict`). */
async function lost(read: OrderDoc): Promise<{ ok: false; error: QueueError; order?: OrderDoc }> {
  const fresh = await findOrderByNumber(read.number);
  if (!fresh) return { ok: false, error: "not_found" };
  return { ok: false, error: fresh.rev === read.rev ? "conflict" : "stale", order: fresh };
}

/** The payment to apply: one that pays the order, else any captured one (which records a mismatch). */
function capturedPayment<P extends { status: string }>(
  payments: readonly P[],
  paid: (p: P) => boolean,
): P | undefined {
  return payments.find(paid) ?? payments.find((p) => p.status === "captured");
}

/**
 * Staff act on a prepaid `pending_payment` order the cron blocked (`checkBlocked`), as the screen
 * last saw it (`body.expectedRev`: a different `rev` is `stale` with the fresh order, and an order
 * that is not blocked is `not_blocked`, before anything is read from the gateway or written):
 *
 * - `recheck` asks the gateway for the order's payments (`gateway_unavailable` on any gateway
 *   error, nothing written). A captured payment goes through `capturePayment` as source `staff`
 *   (the same checks and at-most-once rules as the checkout, webhook and cron; its `payment.paid`
 *   row names the staff member), and the capture that places the order also unblocks it in the
 *   same write. `mismatch` (another amount, a partial refund) leaves the order blocked and the
 *   payment in the mismatch queue. With no captured payment, the block is released
 *   (`clearPaymentCheckBlock`) and the cron checks the order again.
 * - `cancel_unpaid` cancels it through `applyTransition` (by staff, reason
 *   `payment_not_completed`) with a `payment.check_resolved` row in the same transaction. A payment
 *   that lands later is refunded by the cron's sweep of unpaid cancels.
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

  if (body.action === "cancel_unpaid") {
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

  const payable = order.totals.payablePaise;
  let payments;
  try {
    payments = order.payment.gatewayOrderId
      ? await getDeps().payments.fetchOrderPayments(order.payment.gatewayOrderId)
      : [];
  } catch (e) {
    if (!(e instanceof GatewayError)) throw e;
    log.error("payment recheck", e, { orderId });
    return { ok: false, error: "gateway_unavailable" };
  }
  const captured = capturedPayment(payments, (p) => isPaid(p, payable));
  if (captured) {
    let outcome: CaptureOutcome;
    try {
      outcome = await capturePayment({
        order,
        paymentId: captured.id,
        source: "staff",
        actor: staff.actor,
        now,
      });
    } catch (e) {
      if (!(e instanceof GatewayError)) throw e;
      log.error("payment recheck", e, { orderId });
      return { ok: false, error: "gateway_unavailable" };
    }
    if (outcome !== "not_captured") {
      const fresh = (await findOrderByNumber(order.number)) ?? order;
      return { ok: true, outcome, order: fresh };
    }
  }
  const released = await clearPaymentCheckBlock({
    orderId: order._id,
    rev: order.rev,
    now,
    actor: staff.actor,
  });
  return released ? { ok: true, outcome: "released", order: released } : lost(order);
}
