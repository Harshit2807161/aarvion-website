/** Pure order state machine. No DB, no clock: the caller supplies `ctx.at`. */
import { isRxValidOn, type RxSnapshot } from "@/server/prescriptions/validity";

export const ORDER_STATUSES = [
  "pending_payment",
  "placed",
  "confirmed",
  "packed",
  "shipped",
  "delivered",
  "on_hold",
  "cancelled",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export type PaymentMethod = "cod" | "prepaid";
export type PaymentStatus = "pending" | "paid" | "refund_pending" | "refunded";
export type Actor = "customer" | "staff" | "system";

export type OrderForTransition = {
  status: OrderStatus;
  /** The order date. Informational: Rx validity is judged at `ctx.at`, not here. */
  createdAt: Date;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  /** The Rx attached to the order; null when no line needs one (the Rx guard is skipped). */
  rx: RxSnapshot | null;
};

export type OrderEvent =
  | { type: "payment_captured" }
  | { type: "confirm" }
  | { type: "hold"; reason: string }
  | { type: "pack" }
  | { type: "ship"; awb: string; courier: string; trackingUrl?: string }
  | { type: "deliver" }
  | { type: "cancel"; reason: string };

/**
 * What the caller must do in the same write as the status change: `refund` starts the refund,
 * `flag_refund` sets `refund_pending` (the refund waits while the order is on hold), and
 * `unflag_refund` clears it when a held order resumes.
 */
export type OrderEffect = "refund" | "flag_refund" | "unflag_refund";

export type TransitionErrorCode =
  | "invalid_transition"
  | "forbidden_actor"
  | "rx_not_valid"
  | "payment_required"
  | "awb_required"
  | "reason_required";

export type StatusHistoryEntry = {
  from: OrderStatus;
  to: OrderStatus;
  at: Date;
  by: Actor;
  reason?: string;
};

export type TransitionResult =
  | { ok: true; to: OrderStatus; entry: StatusHistoryEntry; effects: OrderEffect[] }
  | { ok: false; error: TransitionErrorCode };

export function initialStatus(method: PaymentMethod): OrderStatus {
  return method === "prepaid" ? "pending_payment" : "placed";
}

/**
 * Allowed edges.
 *
 * Cancel is an edge from pending_payment, placed, on_hold and confirmed for any
 * actor, and from packed and shipped for staff only (cancels after packing,
 * below). The customer-facing "cancel until packed" window is this table and
 * that rule; staff may need `hold` from confirmed and packed, which is why those
 * two are edges too.
 *
 * Rx rule: `confirm`, `pack` and `ship` judge the Rx currently attached to the
 * order at `ctx.at` only. There is no createdAt check here; order placement (O2)
 * owns that. An Rx that lapsed before dispatch fails `rx_not_valid`; staff then
 * `hold` the order (from placed, confirmed or packed), ask the customer for a new
 * Rx, and `confirm` again from on_hold once a replacement is approved.
 *
 * Actors: `payment_captured` is `system` only; `confirm`, `pack`, `ship` and `deliver` are
 * `staff` only; `hold` is `staff` or `system`; `cancel` is open to any
 * actor (the customer-facing "cancel until packed" window is the cancel edges themselves, less the late cancels, which are staff's). The actor is checked after the edge and before the
 * guards.
 *
 * Cancels after packing (D24 I2, controller ruling; the owner may change it): staff alone may
 * cancel a packed or a shipped order, and each only with its one reason (`LATE_CANCEL_REASON`): a
 * packed order found out of stock (`out_of_stock`), and a shipped order the courier returned to
 * sender (`rto`). Any other actor or reason is `invalid_transition`: for them the edge does not
 * exist, which keeps the customer's "cancel until packed" window. The refund effect is the plain
 * cancel's, so a paid order is refunded and a COD one has nothing to settle.
 *
 * Refund deferral (replaces F16): `hold` on a paid order returns `flag_refund`, so the caller
 * sets `refund_pending` and does not refund yet. The order can then resume: `confirm` from
 * `on_hold` with `refund_pending` passes the payment guard and returns `unflag_refund`. `cancel`
 * on a `paid` or `refund_pending` order returns `refund`, the only effect that moves money.
 * `ship` still needs `cod` or `paid`, so a `refund_pending` order cannot ship.
 */
export const ORDER_EDGES: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = Object.freeze({
  pending_payment: Object.freeze(["placed", "cancelled"] as const),
  placed: Object.freeze(["confirmed", "on_hold", "cancelled"] as const),
  on_hold: Object.freeze(["confirmed", "cancelled"] as const),
  confirmed: Object.freeze(["packed", "on_hold", "cancelled"] as const),
  packed: Object.freeze(["shipped", "on_hold", "cancelled"] as const),
  shipped: Object.freeze(["delivered", "cancelled"] as const),
  delivered: Object.freeze([] as const),
  cancelled: Object.freeze([] as const),
});

/** The one reason, and staff the one actor, of a cancel after packing (see `ORDER_EDGES`). */
export const LATE_CANCEL_REASON = Object.freeze({
  packed: "out_of_stock",
  shipped: "rto",
} as const);

/**
 * The cancel reason of an order ended by a rejected prescription (owner, 2026-12-19). Written by
 * the decision's cascade and by an order that goes live on a rejected Rx; nobody picks it by hand.
 */
export const RX_REJECTED_CANCEL_REASON = "prescription_rejected" as const;

/**
 * Whether `event` is a cancel the late-cancel rule refuses: from packed or shipped, anything but
 * staff with that status's reason; from any other status, `rto` (only a shipped order can come
 * back from the courier).
 */
function lateCancelRefused(status: OrderStatus, event: OrderEvent, by: Actor): boolean {
  if (event.type !== "cancel") return false;
  const reason = event.reason.trim();
  if (status === "packed" || status === "shipped") {
    return by !== "staff" || reason !== LATE_CANCEL_REASON[status];
  }
  return reason === LATE_CANCEL_REASON.shipped;
}

const TARGET: Record<OrderEvent["type"], OrderStatus> = {
  payment_captured: "placed",
  confirm: "confirmed",
  hold: "on_hold",
  pack: "packed",
  ship: "shipped",
  deliver: "delivered",
  cancel: "cancelled",
};

const ACTORS: Record<OrderEvent["type"], readonly Actor[]> = {
  payment_captured: ["system"],
  confirm: ["staff"],
  hold: ["staff", "system"],
  pack: ["staff"],
  ship: ["staff"],
  deliver: ["staff"],
  cancel: ["customer", "staff", "system"],
};

const validReason = (reason: string): boolean => {
  const n = reason.trim().length;
  return n >= 1 && n <= 500;
};

function guard(
  order: Readonly<OrderForTransition>,
  event: OrderEvent,
  at: Date,
): TransitionErrorCode | null {
  switch (event.type) {
    case "confirm":
    case "pack":
    case "ship": {
      if (event.type === "ship" && (!event.awb.trim() || !event.courier.trim())) {
        return "awb_required";
      }
      // Compliance: dispensing happens at dispatch, so an expired Rx cannot
      // authorise it. Judge the Rx currently on the order at the moment of this
      // gated transition (`at`) only.
      // A null Rx means no line needs one.
      if (order.rx !== null && !isRxValidOn(order.rx, at)) return "rx_not_valid";
      if (event.type === "pack") return null;
      if (order.paymentMethod === "cod" || order.paymentStatus === "paid") return null;
      // A held order whose refund was deferred may resume.
      if (
        event.type === "confirm" &&
        order.status === "on_hold" &&
        order.paymentStatus === "refund_pending"
      ) {
        return null;
      }
      return "payment_required";
    }
    case "hold":
    case "cancel":
      return validReason(event.reason) ? null : "reason_required";
    default:
      return null;
  }
}

export function transition(
  order: Readonly<OrderForTransition>,
  event: OrderEvent,
  ctx: { at: Date; by: Actor },
): TransitionResult {
  const to = TARGET[event.type];
  // Fail closed on a status outside the table (e.g. a legacy value read from the DB).
  const edges = Object.hasOwn(ORDER_EDGES, order.status) ? ORDER_EDGES[order.status] : [];
  if (!edges.includes(to)) return { ok: false, error: "invalid_transition" };
  if (lateCancelRefused(order.status, event, ctx.by))
    return { ok: false, error: "invalid_transition" };

  if (!ACTORS[event.type].includes(ctx.by)) return { ok: false, error: "forbidden_actor" };

  const error = guard(order, event, ctx.at);
  if (error) return { ok: false, error };

  const entry: StatusHistoryEntry = { from: order.status, to, at: ctx.at, by: ctx.by };
  if (event.type === "hold" || event.type === "cancel") entry.reason = event.reason.trim();

  const effects: OrderEffect[] = [];
  if (event.type === "hold" && order.paymentStatus === "paid") effects.push("flag_refund");
  if (
    event.type === "cancel" &&
    (order.paymentStatus === "paid" || order.paymentStatus === "refund_pending")
  ) {
    effects.push("refund");
  }
  if (event.type === "confirm" && order.paymentStatus === "refund_pending") {
    effects.push("unflag_refund");
  }
  return { ok: true, to, entry, effects };
}
