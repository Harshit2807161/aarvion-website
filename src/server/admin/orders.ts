/**
 * Staff order actions (Phase D, Task D6). Every status change goes through `applyTransition`
 * (its transaction writes the status, the `order.status` audit row and the customer message), and
 * money leaves only through `executeRefund`. This file writes nothing itself: the one other write,
 * the COD cash record, is the store function `recordCodCollected` (ruling R2: `orders.ts` is the
 * only writer of `orders`). Server only. Logs ids and error names only, never an AWB, link, note
 * or address.
 */
import type { ClientSession } from "mongodb";
import { z } from "zod";
import { plainText } from "../account/addresses.ts";
import { appendAudit } from "../audit.ts";
import { withTransaction } from "../db/transaction.ts";
import {
  applyTransition,
  findOrderByNumber,
  recordCodCollected,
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
  z.strictObject({ action: z.literal("cod_collected"), expectedRev }),
]);
export type StaffOrderAction = z.infer<typeof StaffOrderAction>;

export type ActOnOrderError =
  | TransitionErrorCode
  | "conflict"
  | "stale"
  | "not_found"
  | "not_cod"
  | "already_collected"
  | "rx_not_required";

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

/** The order store event of a status action; `cod_collected` is not one. */
function eventFor(
  order: OrderDoc,
  body: Exclude<StaffOrderAction, { action: "cod_collected" }>,
  now: Date,
): OrderStoreEvent | "not_cod" {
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
 *    `cod_collected` on an order already collected is `already_collected` first, whatever the rev;
 * 3. the action becomes an order store event (`deliver` with cash on a COD order stamps
 *    `codCollectedAt`; on a prepaid order it is `not_cod`; `hold` on an order with no Rx is
 *    `rx_not_required`) and goes through `applyTransition` as `by: "staff"`, which writes the
 *    status, the history, the audit row and the customer message in one transaction. A lost race
 *    (`conflict`) is re-read: `stale` with the fresh order if the order moved;
 * 4. `cod_collected` is `recordCodCollected`;
 * 5. after the commit, a `refund` effect runs `executeRefund` and its outcome is `refund`. A throw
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

  if (body.action === "cod_collected") {
    if (order.payment.method !== "cod") return { ok: false, error: "not_cod", order };
    if (order.payment.codCollectedAt !== null) {
      return { ok: false, error: "already_collected", order };
    }
  }
  if (order.rev !== body.expectedRev) return { ok: false, error: "stale", order };

  if (body.action === "cod_collected") {
    if (order.status !== "delivered") return { ok: false, error: "invalid_transition", order };
    const done = await recordCodCollected({
      orderId: order._id,
      rev: order.rev,
      now,
      actor: staff.actor,
    });
    if (done) return { ok: true, order: done, refund: null };
    return lost(order, "already_collected");
  }

  if (body.action === "hold" && !order.rxRequired) {
    return { ok: false, error: "rx_not_required", order };
  }
  const event = eventFor(order, body, now);
  if (event === "not_cod") return { ok: false, error: "not_cod", order };

  // Cash taken at delivery leaves the same trail as `cod_collected`: its audit row commits with
  // the delivery.
  const withCash = event.type === "deliver" && event.codCollectedAt !== undefined;
  const run = (session?: ClientSession) =>
    applyTransition({
      order,
      event,
      by: "staff",
      actor: staff.actor,
      now,
      ...(session ? { session } : {}),
    });
  const res = withCash
    ? await withTransaction(async (session) => {
        const r = await run(session);
        if (r.ok) {
          await appendAudit(
            {
              at: now,
              action: "order.cod_collected",
              actor: staff.actor,
              target: { type: "order", id: order._id.toHexString() },
            },
            { session },
          );
        }
        return r;
      })
    : await run();
  if (!res.ok) {
    if (res.error === "conflict") return lost(order, "conflict");
    return { ok: false, error: res.error, order };
  }
  const refund = res.effects.includes("refund") ? await refundAfterCommit(res.order, now) : null;
  return { ok: true, order: res.order, refund };
}

/** A conditional write missed: the fresh order says whether it moved (`stale`) or what to answer. */
async function lost(
  read: OrderDoc,
  fallback: "conflict" | "already_collected",
): Promise<ActOnOrderResult> {
  const fresh = await findOrderByNumber(read.number);
  if (!fresh) return { ok: false, error: "not_found" };
  if (fallback === "already_collected" && fresh.payment.codCollectedAt !== null) {
    return { ok: false, error: "already_collected", order: fresh };
  }
  return { ok: false, error: fresh.rev === read.rev ? fallback : "stale", order: fresh };
}

async function refundAfterCommit(order: OrderDoc, now: Date): Promise<RefundOutcome> {
  try {
    return await executeRefund(order._id, now);
  } catch (e) {
    log.error("staff cancel refund threw", e, { orderId: order._id.toHexString() });
    return "failed";
  }
}
