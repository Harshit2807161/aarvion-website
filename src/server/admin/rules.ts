/**
 * Pure staff order rules (Phase D): hold and cancel reasons, the ship input, the return window,
 * the MRP confirmation rule, the actions a status offers, the IST day and id parsing. No DB, no
 * clock (callers pass `now`), and runtime imports only zod and pure server modules, so admin
 * client components may import it (`server-imports.test.ts` checks both).
 */
import { z } from "zod";
import { AWB_RE, COURIER_RE, trackingUrlSchema } from "@/server/notifications/rules";
import { readPack } from "@/server/catalogue/pricing";
import { LATE_CANCEL_REASON, ORDER_EDGES, type OrderStatus } from "@/server/orders/status";
import { istDay, istMidnight } from "@/server/prescriptions/validity";

/** Why staff put an order on hold by hand. */
export const STAFF_HOLD_REASONS = ["rx_query"] as const;
export type StaffHoldReason = (typeof STAFF_HOLD_REASONS)[number];

/**
 * The hold reasons never chosen by hand. `revoked` is the cascade's, for an order already confirmed
 * or packed. `rejected` and `notApproved` are on orders held before a rejection cancelled them at
 * once (2026-12-19); like any hold they are cancelled, and refunded if paid, after 7 days.
 */
export const RX_HOLD_REASON = {
  rejected: "rx_rejected",
  revoked: "rx_revoked",
  notApproved: "prescription_not_approved",
} as const;

/**
 * What rejecting a prescription does to an order on it, by the order's status (owner, 2026-12-19):
 * one still waiting on it is cancelled at once; one already confirmed or packed (a revoked
 * approval) is held; null is left as it is. The cascade and the staff confirmation both read this.
 */
export type RxRejectEffect = "cancel" | "hold" | null;
export function rxRejectEffect(status: OrderStatus): RxRejectEffect {
  if (status === "pending_payment" || status === "placed" || status === "on_hold") return "cancel";
  return status === "confirmed" || status === "packed" ? "hold" : null;
}

/** The staff-only cancel codes; `orders.ts` `CANCEL_CODES` includes them. */
export const STAFF_CANCEL_CODES = ["customer_request", "out_of_stock", "undeliverable"] as const;
/** Every reason staff may give for a cancel (the last three are already order cancel codes). */
export const STAFF_CANCEL_REASONS = [
  ...STAFF_CANCEL_CODES,
  "prescription_not_approved",
  "payment_not_completed",
  "other",
] as const;
export type StaffCancelReason = (typeof STAFF_CANCEL_REASONS)[number];

/**
 * The reasons the cancel form offers on an order in `status`: a packed order only
 * `out_of_stock` (`LATE_CANCEL_REASON`, D24 I2); before packing every staff reason. A shipped
 * order is not cancelled from the form: its cancel is "Returned to sender" (`rto`).
 */
export function staffCancelReasonsFor(status: OrderStatus): readonly StaffCancelReason[] {
  return status === "packed" ? [LATE_CANCEL_REASON.packed] : STAFF_CANCEL_REASONS;
}

/**
 * The ship form. Each field follows N's `NotifyVars` rule exactly (ruling R1: the patterns come
 * from `notifications/rules.ts`), so a value staff can save always reaches the shipped message.
 * The courier is trimmed; the AWB loses all whitespace ("7743 2209 187" → "77432209187").
 */
export const ShipInput = z.strictObject({
  courier: z.string().trim().regex(COURIER_RE),
  awb: z
    .string()
    .transform((s) => s.replace(/\s+/g, ""))
    .pipe(z.string().regex(AWB_RE)),
  trackingUrl: trackingUrlSchema.optional(),
});
export type ShipInput = z.infer<typeof ShipInput>;

export const RETURN_REASONS = ["damaged", "wrong_item", "expired"] as const;
export type ReturnReason = (typeof RETURN_REASONS)[number];
/** 48 hours from the `delivered` history entry, inclusive. */
export const RETURN_WINDOW_MS = 172_800_000;

/** Whether a problem reported at `reportedAt` is inside the return window. */
export function returnWindow(i: {
  deliveredAt: Date;
  reportedAt: Date;
  now: Date;
}): "ok" | "reported_in_future" | "reported_before_delivery" | "window_closed" {
  const reported = i.reportedAt.getTime();
  const delivered = i.deliveredAt.getTime();
  if (reported > i.now.getTime()) return "reported_in_future";
  if (reported < delivered) return "reported_before_delivery";
  return reported - delivered <= RETURN_WINDOW_MS ? "ok" : "window_closed";
}

/** An MRP change of more than this share of the old MRP needs `confirmLargeMrpChange: true`. */
export const MRP_CONFIRM_RATIO = 0.25;
/** The highest MRP staff may set (₹1,00,000); the lowest is `catalogue/pricing` `MIN_MRP_PAISE`. */
export const MAX_MRP_PAISE = 10_000_000;

/** True when `|to − from| / from > 0.25`, or when there is no positive `from` to compare with. */
export function mrpNeedsConfirm(fromPaise: number, toPaise: number): boolean {
  if (!(fromPaise > 0)) return true;
  return Math.abs(toPaise - fromPaise) > fromPaise * MRP_CONFIRM_RATIO;
}

/**
 * True when a new pack label changes the strips in a pack, and with them its price and what staff
 * pack, or the tablets in a strip, which customers are shown. Asked like a large MRP change (`confirmLargeMrpChange`).
 */
export function packNeedsConfirm(fromLabel: string, toLabel: string): boolean {
  const [from, to] = [readPack(fromLabel), readPack(toLabel)];
  return from?.strips !== to?.strips || from?.count !== to?.count;
}

/**
 * The Rx status on which a `placed` order waits for a staff confirm: the approval's cascade has
 * already run, so nothing else will move it (an order on a pending Rx moves when the pharmacist
 * decides). Shared by the Rx queue's `needsConfirm` flag and the orders `needs_confirm` queue.
 */
export const RX_STATUS_AWAITING_CONFIRM = "approved" as const;

export type StaffAction =
  | "confirm"
  | "hold"
  | "pack"
  | "ship"
  | "deliver"
  | "cancel"
  | "return_to_sender"
  | "cod_collected";

/**
 * The staff event that reaches each status. `placed` has none: its edge from `pending_payment` is
 * `payment_captured`, system only (ruling R18), so a `pending_payment` order offers only cancel.
 */
const EVENT_TO: Partial<Record<OrderStatus, StaffAction>> = {
  confirmed: "confirm",
  on_hold: "hold",
  packed: "pack",
  shipped: "ship",
  delivered: "deliver",
  cancelled: "cancel",
};

/**
 * The actions to offer staff on an order: the edges out of `status` mapped to their events, in
 * `ORDER_EDGES` order, plus `cod_collected` for a delivered COD order not yet collected. A shipped
 * order's cancel edge is `return_to_sender` (the courier brought it back: `rto`, D24 I2). It does
 * not judge guards (an expired Rx, an unpaid order); `applyTransition` does.
 */
export function staffActions(o: {
  status: OrderStatus;
  method: "cod" | "prepaid";
  codCollectedAt: Date | null;
}): StaffAction[] {
  const edges = Object.hasOwn(ORDER_EDGES, o.status) ? ORDER_EDGES[o.status] : [];
  const actions = edges.flatMap((to): StaffAction[] => {
    if (to === "cancelled" && o.status === "shipped") return ["return_to_sender"];
    const action = EVENT_TO[to];
    return action ? [action] : [];
  });
  if (o.status === "delivered" && o.method === "cod" && o.codCollectedAt === null) {
    actions.push("cod_collected");
  }
  return actions;
}

const DAY_MS = 86_400_000;

/** The IST calendar day containing `now`: `[start, end)` (IST has no DST, so 24 hours). */
export function istDayRange(now: Date): { start: Date; end: Date } {
  const start = istMidnight(istDay(now));
  return { start, end: new Date(start.getTime() + DAY_MS) };
}

/** An ObjectId as it arrives in a URL or a body: 24 lowercase hex characters. */
export const objectIdHex = z.string().regex(/^[0-9a-f]{24}$/);
