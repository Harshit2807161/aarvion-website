import type { AddressSnapshot } from "../account/addresses.ts";
import type { CartTotals } from "../catalogue/cart-totals.ts";
import { RX_HOLD_REASON } from "../admin/rules.ts";
import { verifiedDestination } from "../notifications/rules.ts";
import { smsOffered } from "../notifications/sms-config.ts";
import type { RxListItem } from "../prescriptions/review.ts";
import type { OrderDoc } from "./orders.ts";
import { canCustomerCancel, ON_HOLD_TTL_MS, stripsOf, type OrderLine } from "./rules.ts";
import {
  RX_REJECTED_CANCEL_REASON,
  type Actor,
  type OrderStatus,
  type PaymentMethod,
  type PaymentStatus,
} from "./status.ts";

/**
 * The customer's read-only views of an order (pure: no I/O, no clock, no writes). Everything comes
 * from the order's stored snapshot, so a later MRP change never alters an order already placed.
 * A view carries only what the owner sees: no ids, no gateway ids, no AWB, no idempotency key.
 */

export type TimelineStep = {
  key: "placed" | "rx" | "confirmed" | "packed" | "shipped" | "delivered" | "cancelled";
  state: "done" | "current" | "todo" | "bad";
  /** ISO instant, or null while the step has not happened. */
  at: string | null;
  rx?: "under_review" | "approved" | "rejected";
  shipment?: { courier: string; trackingUrl: string | null };
};

type Stage = Exclude<TimelineStep["key"], "cancelled">;
const FLOW: readonly Stage[] = ["placed", "rx", "confirmed", "packed", "shipped", "delivered"];

/** The last time the order entered `status`, from its history. */
function enteredAt(order: OrderDoc, status: OrderStatus): string | null {
  for (let i = order.statusHistory.length - 1; i >= 0; i--) {
    const e = order.statusHistory[i]!;
    if (e.to === status) return e.at.toISOString();
  }
  return null;
}

const reached = (order: OrderDoc, status: OrderStatus) => enteredAt(order, status) !== null;

/** The last hold was a revoked approval's. A shipped order is never held, so it never shipped. */
const heldByRevoke = (order: OrderDoc) =>
  order.statusHistory.findLast((e) => e.to === "on_hold")?.reason === RX_HOLD_REASON.revoked;

/** The flow steps an active order has completed, as the index of the first one still ahead. */
const FRONT: Partial<Record<OrderStatus, number>> = {
  pending_payment: 0, // placed is current
  placed: 1, // rx is current
  on_hold: 1, // rx is bad
  confirmed: 3, // packed is current
  packed: 4,
  shipped: 5,
  delivered: 6, // all done
};

export function orderTimeline(order: OrderDoc, rx: RxListItem | null): TimelineStep[] {
  const placedAt = order.createdAt.toISOString();
  const shipment = order.shipment
    ? { courier: order.shipment.courier, trackingUrl: order.shipment.trackingUrl }
    : undefined;
  const withShipment = (s: TimelineStep): TimelineStep =>
    s.key === "shipped" && shipment && s.state === "done" ? { ...s, shipment } : s;

  if (order.status === "cancelled") {
    const steps: TimelineStep[] = [{ key: "placed", state: "done", at: placedAt }];
    if (order.rxRequired) {
      if (order.cancel?.reason === RX_REJECTED_CANCEL_REASON) {
        steps.push({ key: "rx", state: "bad", at: enteredAt(order, "cancelled"), rx: "rejected" });
      } else if (heldByRevoke(order)) {
        // Approved once, but the approval was withdrawn before the order shipped and held it.
        steps.push({ key: "rx", state: "bad", at: enteredAt(order, "on_hold"), rx: "rejected" });
      } else if (reached(order, "confirmed")) {
        steps.push({ key: "rx", state: "done", at: enteredAt(order, "confirmed"), rx: "approved" });
      } else if (reached(order, "on_hold")) {
        steps.push({ key: "rx", state: "bad", at: enteredAt(order, "on_hold"), rx: "rejected" });
      }
    }
    for (const key of ["confirmed", "packed", "shipped"] as const) {
      const at = enteredAt(order, key);
      if (at) steps.push(withShipment({ key, state: "done", at }));
    }
    steps.push({
      key: "cancelled",
      state: "bad",
      at: enteredAt(order, "cancelled") ?? order.updatedAt.toISOString(),
    });
    // By time: an order confirmed, held, then cancelled by a revoke was confirmed first. The sort
    // is stable, so steps of one instant keep the order above.
    return steps.sort((a, b) => Date.parse(a.at!) - Date.parse(b.at!));
  }

  // Without an Rx step, the wait for confirmation is the confirmed step.
  const base = FRONT[order.status] ?? 0;
  const front = base === 1 && !order.rxRequired ? 2 : base;
  const onHold = order.status === "on_hold";
  const rxRejected = onHold || (front === 1 && rx?.status === "rejected");
  const steps: TimelineStep[] = [];
  FLOW.forEach((key, i) => {
    if (key === "rx" && !order.rxRequired) return;
    const state: TimelineStep["state"] = i < front ? "done" : i === front ? "current" : "todo";
    if (key === "placed") {
      steps.push({ key, state, at: state === "current" ? null : placedAt });
      return;
    }
    if (key === "rx") {
      if (rxRejected) {
        steps.push({ key, state: "bad", at: enteredAt(order, "on_hold"), rx: "rejected" });
      } else if (state === "done") {
        steps.push({ key, state, at: enteredAt(order, "confirmed"), rx: "approved" });
      } else {
        steps.push({ key, state, at: null, rx: "under_review" });
      }
      return;
    }
    // A held order that was confirmed once has not reached confirmed now.
    if (onHold) {
      const noRxHold = key === "confirmed" && !order.rxRequired;
      steps.push({
        key,
        state: noRxHold ? "bad" : "todo",
        at: noRxHold ? enteredAt(order, "on_hold") : null,
      });
      return;
    }
    steps.push(withShipment({ key, state, at: state === "done" ? enteredAt(order, key) : null }));
  });
  return steps;
}

/**
 * When reconcile auto-cancels (with refund) an `on_hold` order that is not resolved: 7 days after
 * the hold, whatever its reason (ruling R8). Null for an order not on hold. Staff and the customer
 * are shown the same instant.
 */
export function holdAutoCancelAt(order: OrderDoc): Date | null {
  if (order.status !== "on_hold") return null;
  const held = order.statusHistory.at(-1);
  return held ? new Date(held.at.getTime() + ON_HOLD_TTL_MS) : null;
}

export type OrderNotify = { sms: boolean; email: boolean };

/** The part of the customer's user document the view reads: which channels are verified. */
export type NotifyUser = Parameters<typeof verifiedDestination>[0];

export type OrderView = {
  number: string;
  status: OrderStatus;
  placedAt: string;
  lines: OrderLine[];
  totals: CartTotals;
  /** `codCollected`: a COD order whose cash staff have recorded (`payment.codCollectedAt`). */
  payment: { method: PaymentMethod; status: PaymentStatus; codCollected: boolean };
  address: AddressSnapshot;
  rx: RxListItem | null;
  timeline: TimelineStep[];
  canCancel: boolean;
  canPay: boolean;
  /** When an order on hold is cancelled if nothing is settled (ISO), else null. */
  holdEndsAt: string | null;
  /**
   * Which channels the customer has verified, so the page can say how they will hear about the
   * order. Booleans only: the number and address themselves never leave the server here.
   */
  notify: OrderNotify;
  /** `by` says who cancelled (the stored actor), so a page never guesses it from the reason code. */
  /** Why and by whom; never the note, which is staff-only (returns-flow ruling, H16). */
  cancel: { reason: string; by: Actor } | null;
  /**
   * An approved return of a delivered order, else null (an open or refused one is settled by
   * customer care, not shown). `settled`: staff recorded a COD return's cash as handed back.
   */
  return: { settled: boolean } | null;
};

/**
 * The order page's model. `onlineEnabled` is `onlinePaymentsEnabled()`, passed in so this stays
 * pure; `canPay` is a prepaid order still awaiting payment while online payments are on.
 * `user` is the order's customer (the route has it): `notify` is which of their channels are verified.
 * `now` is accepted for symmetry with the other views and not used: nothing here is time-derived.
 */
export function toOrderView(
  order: OrderDoc,
  rx: RxListItem | null,
  _now: Date,
  onlineEnabled: boolean,
  user: NotifyUser,
): OrderView {
  return {
    number: order.number,
    status: order.status,
    placedAt: order.createdAt.toISOString(),
    lines: order.lines,
    totals: order.totals,
    payment: {
      method: order.payment.method,
      status: order.payment.status,
      codCollected: order.payment.method === "cod" && order.payment.codCollectedAt != null,
    },
    address: order.address,
    rx,
    timeline: orderTimeline(order, rx),
    canCancel: canCustomerCancel(order.status),
    canPay:
      order.payment.method === "prepaid" &&
      order.status === "pending_payment" &&
      rx?.status !== "rejected" &&
      onlineEnabled,
    holdEndsAt: holdAutoCancelAt(order)?.toISOString() ?? null,
    notify: {
      sms: smsOffered() && verifiedDestination(user, "sms") !== null,
      email: verifiedDestination(user, "email") !== null,
    },
    cancel: order.cancel ? { reason: order.cancel.reason, by: order.cancel.by } : null,
    return:
      order.return?.status === "approved" ? { settled: order.return.settledAt != null } : null,
  };
}

export type OrderSummary = {
  number: string;
  status: OrderStatus;
  placedAt: string;
  /** "Sacuwin 100 × 2 (6 strips), Hyloage Eye Drops × 1". */
  itemsLabel: string;
  packs: number;
  payablePaise: number;
};

/** One line per medicine; a pack of several strips also says the strips, which is what is packed. */
export function itemsLabel(
  lines: readonly { name: string; qty: number; stripsPerPack?: number }[],
): string {
  return lines
    .map((l) => {
      const strips = stripsOf(l) > 1 ? ` (${l.qty * stripsOf(l)} strips)` : "";
      return `${l.name} × ${l.qty}${strips}`;
    })
    .join(", ");
}

export function toOrderSummary(order: OrderDoc): OrderSummary {
  return {
    number: order.number,
    status: order.status,
    placedAt: order.createdAt.toISOString(),
    itemsLabel: itemsLabel(order.lines),
    packs: order.totals.packs,
    payablePaise: order.totals.payablePaise,
  };
}
