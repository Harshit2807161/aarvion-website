/**
 * Staff order actions (Phase D, Task D6). Every status change goes through `applyTransition`
 * (its transaction writes the status, the `order.status` audit row and the customer message), and
 * money leaves only through `executeRefund`. This file writes nothing itself: every
 * order write is a store function in `orders.ts` (ruling R2: it is the only writer of `orders`). Server only. Logs ids and error names only, never an AWB, link, note
 * or address.
 */
import { z } from "zod";
import { plainText } from "../account/addresses.ts";
import {
  applyTransition,
  findOrderByNumber,
  type OrderDoc,
  type OrderStoreEvent,
} from "../orders/orders.ts";
import { executeRefund, type RefundOutcome } from "../orders/refunds.ts";
import { ON_HOLD_TTL_MS } from "../orders/rules.ts";
import type { TransitionErrorCode } from "../orders/status.ts";
import { log } from "../log.ts";
import type { StaffContext } from "./guard.ts";
import {
  ShipInput,
  STAFF_CANCEL_REASONS,
  STAFF_HOLD_REASONS,
  staffActions,
  type StaffAction,
} from "./rules.ts";

const expectedRev = z.int().min(0);

/** The action route's body: the order as the screen last saw it (`expectedRev`) and the action. */
export const StaffOrderAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("confirm"), expectedRev }),
  z.strictObject({ action: z.literal("hold"), reason: z.enum(STAFF_HOLD_REASONS), expectedRev }),
  z.strictObject({ action: z.literal("pack"), expectedRev }),
  z.strictObject({ action: z.literal("ship"), ...ShipInput.shape, expectedRev }),
  z.strictObject({ action: z.literal("deliver"), cashCollected: z.boolean(), expectedRev }),
  z.strictObject({
    action: z.literal("cancel"),
    reason: z.enum(STAFF_CANCEL_REASONS),
    note: plainText(1, 500).optional(),
    expectedRev,
  }),
]);
export type StaffOrderAction = z.infer<typeof StaffOrderAction>;

export type ActOnOrderError =
  TransitionErrorCode | "conflict" | "stale" | "not_found" | "not_cod" | "rx_not_required";

export type ActOnOrderResult =
  | { ok: true; order: OrderDoc; refund: RefundOutcome | null }
  | { ok: false; error: ActOnOrderError; order?: OrderDoc };

/**
 * The actions to offer staff on `order`: `staffActions`, less `hold` unless the order needs an Rx
 * (ruling R8: a hold's message and auto-cancel are about the prescription).
 */
export function offeredActions(order: OrderDoc): StaffAction[] {
  return staffActions({
    status: order.status,
    method: order.payment.method,
    codCollectedAt: order.payment.codCollectedAt,
  }).filter((a) => a !== "hold" || order.rxRequired);
}

/**
 * When reconcile auto-cancels (with refund) an `on_hold` order that is not resolved: 7 days after
 * the hold, whatever its reason (ruling R8). Null for an order not on hold.
 */
export function holdAutoCancelAt(order: OrderDoc): Date | null {
  if (order.status !== "on_hold") return null;
  const held = order.statusHistory.at(-1);
  return held ? new Date(held.at.getTime() + ON_HOLD_TTL_MS) : null;
}

/** The order store event of a staff action. */
function eventFor(order: OrderDoc, body: StaffOrderAction, now: Date): OrderStoreEvent | "not_cod" {
  switch (body.action) {
    case "confirm":
      return { type: "confirm" };
    case "hold":
      return { type: "hold", reason: body.reason };
    case "pack":
      return { type: "pack" };
    case "ship":
      return {
        type: "ship",
        courier: body.courier,
        awb: body.awb,
        ...(body.trackingUrl === undefined ? {} : { trackingUrl: body.trackingUrl }),
      };
    case "deliver":
      if (!body.cashCollected) return { type: "deliver" };
      return order.payment.method === "cod" ? { type: "deliver", codCollectedAt: now } : "not_cod";
    case "cancel":
      return {
        type: "cancel",
        reason: body.reason,
        ...(body.note === undefined ? {} : { note: body.note }),
      };
  }
}

/**
 * A staff member acts on order `number`, as the screen last saw it (`body.expectedRev`):
 *
 * 1. the order is read with no owner filter (`not_found`);
 * 2. a different `rev` is `stale`, with the fresh order, before anything is judged or written;
 * 3. the action becomes an order store event (`deliver` with cash on a COD order stamps
 *    `codCollectedAt`; on a prepaid order it is `not_cod`; `hold` on an order with no Rx is
 *    `rx_not_required`) and goes through `applyTransition` as `by: "staff"`, which writes the
 *    status, the history, the audit row and the customer message in one transaction. A lost race
 *    (`conflict`) is re-read: `stale` with the fresh order if the order moved;
 * 4. after the commit, a `refund` effect runs `executeRefund` and its outcome is `refund`. A throw
 *    is logged by error name and answered `refund: "failed"`: the order is `refund_pending` and
 *    the cron finishes it.
 */
export async function actOnOrder(i: {
  number: string;
  body: StaffOrderAction;
  staff: StaffContext;
  now: Date;
}): Promise<ActOnOrderResult> {
  const { body, staff, now } = i;
  const order = await findOrderByNumber(i.number);
  if (!order) return { ok: false, error: "not_found" };

  if (order.rev !== body.expectedRev) return { ok: false, error: "stale", order };

  if (body.action === "hold" && !order.rxRequired) {
    return { ok: false, error: "rx_not_required", order };
  }
  const event = eventFor(order, body, now);
  if (event === "not_cod") return { ok: false, error: "not_cod", order };

  const res = await applyTransition({
    order,
    event,
    by: "staff",
    actor: staff.actor,
    now,
  });
  if (!res.ok) {
    if (res.error === "conflict") return lost(order);
    return { ok: false, error: res.error, order };
  }
  const refund = res.effects.includes("refund") ? await refundAfterCommit(res.order, now) : null;
  return { ok: true, order: res.order, refund };
}

/** A conditional write missed: the fresh order says whether it moved (`stale`) or not (`conflict`). */
async function lost(read: OrderDoc): Promise<ActOnOrderResult> {
  const fresh = await findOrderByNumber(read.number);
  if (!fresh) return { ok: false, error: "not_found" };
  return { ok: false, error: fresh.rev === read.rev ? "conflict" : "stale", order: fresh };
}

async function refundAfterCommit(order: OrderDoc, now: Date): Promise<RefundOutcome> {
  try {
    return await executeRefund(order._id, now);
  } catch (e) {
    log.error("staff cancel refund threw", e, { orderId: order._id.toHexString() });
    return "failed";
  }
}
