/**
 * Order rules shared by the server and the client (checkout, order pages). Client-safe: at
 * runtime it imports only the pure `catalogue/pricing`, `catalogue/cart-totals` and
 * `prescriptions/validity`; everything else is a type-only import
 * (`src/components/server-imports.test.ts`). No clock: callers pass the instant.
 */
import type { ProductImage } from "@/server/catalogue/schema";
import type { PricedLine } from "@/server/cart/service";
import { cartTotals, type CartTotals } from "@/server/catalogue/cart-totals";
import { readPack, saleUnit, stripsPerPack } from "@/server/catalogue/pricing";
import { isRxValidOn, RX_UNUSED_MS, type RxSnapshot } from "@/server/prescriptions/validity";
import type { OrderStatus } from "./status";

/** Cash on delivery is allowed up to and including Rs 5,000. */
export const COD_LIMIT_PAISE = 500_000;
/** An unpaid pending_payment order is cancelled after 60 minutes. */
export const PENDING_PAYMENT_TTL_MS = 3_600_000;
/** After 15 minutes without a capture, the cron asks the gateway whether it was paid. */
export const CAPTURE_CHECK_AFTER_MS = 900_000;
/** An on_hold order with no approved replacement Rx is cancelled after 7 days. */
export const ON_HOLD_TTL_MS = 604_800_000;

export const CANCEL_REASONS = [
  "ordered_by_mistake",
  "change_items",
  "change_address",
  "prescription_changed",
  "other",
] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];
export const CANCEL_NOTE_MAX = 500;

/** The statuses a customer may cancel from: the cancel edges, nothing after packing. */
export const CUSTOMER_CANCELLABLE: readonly OrderStatus[] = Object.freeze([
  "pending_payment",
  "placed",
  "on_hold",
  "confirmed",
] as const);

export function canCustomerCancel(status: OrderStatus): boolean {
  return CUSTOMER_CANCELLABLE.includes(status);
}

export function paymentOptions(i: { payablePaise: number; onlineEnabled: boolean }): {
  online: boolean;
  cod: { allowed: boolean; reason: "over_limit" | null };
} {
  const allowed = i.payablePaise <= COD_LIMIT_PAISE;
  return {
    online: i.onlineEnabled,
    cod: { allowed, reason: allowed ? null : "over_limit" },
  };
}

export function rxNeeded(lines: readonly { rxRequired: boolean }[]): boolean {
  return lines.some((l) => l.rxRequired);
}

/**
 * Whether a new order may use the Rx at `at`: an approved one must be in date, and a pending one
 * under `RX_UNUSED_MS` old. The retention run deletes an unused pending one a day after that, so an
 * order judged here has committed long before its Rx could go: never widen this without that.
 */
export function rxUsableAt(
  rx: RxSnapshot & { createdAt: Date },
  at: Date,
): "ok" | "rx_rejected" | "rx_expired" {
  if (rx.status === "rejected") return "rx_rejected";
  if (rx.status === "pending") {
    return at.getTime() - rx.createdAt.getTime() < RX_UNUSED_MS ? "ok" : "rx_expired";
  }
  return isRxValidOn(rx, at) ? "ok" : "rx_expired";
}

export type OrderLine = {
  slug: string;
  name: string;
  packLabel: string;
  rxRequired: boolean;
  /**
   * Strips in one of the `qty` packs. Absent on an order placed before packs held several strips:
   * one strip (`stripsOf`). A bottle is 1.
   */
  stripsPerPack?: number;
  /** The MRP of one whole pack, and what it was sold at. Frozen. */
  mrpPaise: number;
  unitPaise: number;
  qty: number;
  image: ProductImage;
};

/** Strips in one pack of a stored line. */
export const stripsOf = (l: { stripsPerPack?: number }): number => l.stripsPerPack ?? 1;

type Counted = { packLabel: string; stripsPerPack?: number; qty: number };

/** What staff take off the shelf for a line: "6 strips (60 tablets)", or "2 × 10 ml". */
export function pickText(l: Counted): string {
  const n = l.qty * stripsOf(l);
  const pack = readPack(l.packLabel);
  if (!pack?.count) return `${n} × ${l.packLabel}`;
  return `${n} ${n === 1 ? "strip" : "strips"} (${n * pack.count} ${pack.noun})`;
}

/**
 * How many of today's packs (`packLabel`) give at least the tablets a past line held, so ordering
 * 3 single strips again does not put 3 packs of 3 strips in the cart.
 */
export function reorderQty(l: Counted, packLabel: string): number {
  const then = readPack(l.packLabel);
  const now = readPack(packLabel);
  if (!then?.count || !now?.count) return l.qty;
  return Math.ceil((l.qty * stripsOf(l) * then.count) / (stripsPerPack(packLabel) * now.count));
}

/** The lines as stored on an order, with the pack, its MRP and its price frozen, and their totals. */
export function snapshotLines(lines: readonly PricedLine[]): {
  lines: OrderLine[];
  totals: CartTotals;
} {
  return {
    lines: lines.map((l) => ({
      slug: l.slug,
      name: l.name,
      packLabel: l.packLabel,
      rxRequired: l.rxRequired,
      ...saleUnit(l),
      qty: l.qty,
      image: l.image,
    })),
    totals: cartTotals(lines),
  };
}
