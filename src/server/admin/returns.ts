/**
 * Staff returns (Phase D, Task D9): open a return on a delivered order, then approve or reject it.
 * The writes are the store functions `openReturn` and `decideReturn` (ruling R2); an approved
 * prepaid return becomes a due refund and `executeRefund` moves the money after the commit, like a
 * cancel's. Server only. Logs ids and error names only, never the note.
 */
import { z } from "zod";
import { plainText } from "../account/addresses.ts";
import {
  decideReturn,
  findOrderByNumber,
  openReturn,
  settleReturn,
  type OrderDoc,
} from "../orders/orders.ts";
import { executeRefund, type RefundOutcome } from "../orders/refunds.ts";
import { log } from "../log.ts";
import type { StaffContext } from "./guard.ts";
import { RETURN_REASONS, returnWindow, type ReturnReason } from "./rules.ts";

const expectedRev = z.int().min(0);

/** The return route's body: the order as the screen last saw it (`expectedRev`) and the action. */
export const ReturnBody = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("open"),
    reason: z.enum(RETURN_REASONS),
    reportedAt: z.iso.datetime(),
    note: plainText(1, 500).optional(),
    expectedRev,
  }),
  z.strictObject({ action: z.literal("approve"), expectedRev }),
  z.strictObject({ action: z.literal("reject"), expectedRev }),
  z.strictObject({ action: z.literal("settle"), expectedRev }),
]);
export type ReturnBody = z.infer<typeof ReturnBody>;

export type ActOnReturnError =
  | "not_found"
  | "stale"
  | "not_delivered"
  | "return_exists"
  | "no_open_return"
  | "not_refundable"
  | "not_settleable"
  | "customer_erased"
  | Exclude<ReturnType<typeof returnWindow>, "ok">;

export type ActOnReturnResult =
  | { ok: true; order: OrderDoc; refund: RefundOutcome | null }
  | { ok: false; error: ActOnReturnError; order?: OrderDoc };

/**
 * What any staff read or answer says of a return: its state, reason and settlement, never the note
 * or a staff id. The one projection of the return record (the detail read and the return route).
 */
export function returnBrief(order: OrderDoc): {
  status: "open" | "approved" | "rejected";
  reason: ReturnReason;
  settlement: "gateway" | "offline" | null;
  settled: boolean;
} | null {
  const r = order.return;
  if (!r) return null;
  return {
    status: r.status,
    reason: r.reason,
    settlement: r.settlement,
    settled: (r.settledAt ?? null) !== null,
  };
}

/** When the order was delivered: the `at` of the last history entry that moved it there. */
function deliveredAt(order: OrderDoc): Date | null {
  return order.statusHistory.findLast((h) => h.to === "delivered")?.at ?? null;
}

/**
 * Staff act on the return of order `number`, as the screen last saw it (`body.expectedRev`):
 *
 * 1. the order is read with no owner filter (`not_found`); a different `rev` is `stale`, with the
 *    fresh order, before anything else is judged;
 * 2. `open` needs a `delivered` order (`not_delivered`) with no return (`return_exists`), and a
 *    report inside the window measured from its delivery (`returnWindow`);
 *    `approve` and `reject` need an open return (`no_open_return`), and approving a prepaid order
 *    that is not `paid` is `not_refundable` (nothing written);
 *    `settle` records the cash-back of an approved COD return (`not_settleable` otherwise); on one
 *    already settled it answers ok and writes nothing (before the rev check: a double click);
 * 3. the store function writes conditionally on `rev`; a lost race is `stale`;
 * 4. after an approved prepaid return commits, `executeRefund` runs and its outcome is `refund`.
 *    A throw is logged by error name and answered `failed`: the order is `refund_pending` and the
 *    reconcile cron finishes it.
 */
export async function actOnReturn(i: {
  number: string;
  body: ReturnBody;
  staff: StaffContext;
  now: Date;
}): Promise<ActOnReturnResult> {
  const { body, staff, now } = i;
  const order = await findOrderByNumber(i.number);
  if (!order) return { ok: false, error: "not_found" };
  if (body.action === "settle" && order.return?.settledAt) {
    return { ok: true, order, refund: null };
  }
  if (order.rev !== body.expectedRev) return { ok: false, error: "stale", order };

  if (body.action === "settle") {
    const cashDue =
      order.status === "delivered" &&
      order.return?.status === "approved" &&
      order.return.settlement === "offline";
    if (!cashDue) return { ok: false, error: "not_settleable", order };
    const settled = await settleReturn({
      orderId: order._id,
      rev: order.rev,
      now,
      actor: staff.actor,
    });
    if (settled) return { ok: true, order: settled, refund: null };
    // Lost the race: if the winner was another settle, this one is a repeat.
    const fresh = await findOrderByNumber(order.number);
    return fresh?.return?.settledAt ? { ok: true, order: fresh, refund: null } : lost(order);
  }

  if (body.action === "open") {
    if (order.status !== "delivered") return { ok: false, error: "not_delivered", order };
    if (order.return) return { ok: false, error: "return_exists", order };
    const delivered = deliveredAt(order);
    if (!delivered) return { ok: false, error: "not_delivered", order };
    const reportedAt = new Date(body.reportedAt);
    const window = returnWindow({ deliveredAt: delivered, reportedAt, now });
    if (window !== "ok") return { ok: false, error: window, order };
    const opened = await openReturn({
      orderId: order._id,
      rev: order.rev,
      reason: body.reason,
      reportedAt,
      note: body.note ?? null,
      now,
      actor: staff.actor,
    });
    // H16 m13: the customer was erased meanwhile; no return is opened on their order.
    if (opened === "customer_erased") return { ok: false, error: "customer_erased", order };
    return opened ? { ok: true, order: opened, refund: null } : lost(order);
  }

  if (order.status !== "delivered" || order.return?.status !== "open") {
    return { ok: false, error: "no_open_return", order };
  }
  const { method, status, paymentId } = order.payment;
  if (body.action === "approve" && method !== "cod" && !(status === "paid" && paymentId !== null)) {
    return { ok: false, error: "not_refundable", order };
  }
  const decided = await decideReturn({
    orderId: order._id,
    rev: order.rev,
    decision: body.action,
    now,
    actor: staff.actor,
  });
  if (!decided) return lost(order);
  const refund =
    decided.return?.settlement === "gateway" ? await refundAfterCommit(decided, now) : null;
  return { ok: true, order: decided, refund };
}

/**
 * A conditional write missed. Every write bumps `rev` and the read passed every check, so the
 * order moved.
 */
async function lost(read: OrderDoc): Promise<ActOnReturnResult> {
  const fresh = await findOrderByNumber(read.number);
  if (!fresh) return { ok: false, error: "not_found" };
  return { ok: false, error: "stale", order: fresh };
}

async function refundAfterCommit(order: OrderDoc, now: Date): Promise<RefundOutcome> {
  try {
    return await executeRefund(order._id, now);
  } catch (e) {
    log.error("return refund threw", e, { orderId: order._id.toHexString() });
    return "failed";
  }
}
