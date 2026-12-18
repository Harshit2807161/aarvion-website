/**
 * Browser client for the customer order routes: `GET /api/orders`, `GET`, `cancel`, `reorder` and
 * `pay` under `/api/orders/[number]`. It shares the checkout client's transport (`run`): nothing
 * here throws. A transport failure, a 15 s timeout, a non-JSON body, a 200 that lacks its shape or
 * an unexpected status is `{ ok: false, error: "network" }`; a refusal keeps the server's code
 * (`not_found` for a missing order and for another customer's alike, `not_cancellable`,
 * `payment_received`, `payment_check_unavailable`,
 * `not_payable`, `rate_limited`, `unauthenticated`). Nothing is logged: order numbers, addresses
 * and cancel notes are the customer's.
 */
import {
  asCart,
  isObject,
  payOrder as payOrderCall,
  run,
  type CheckoutFailure,
} from "@/components/checkout/checkout-api";
import type { CartView } from "@/server/cart/service";
import type { CancelReason } from "@/server/orders/rules";
import type { OrderSummary, OrderView } from "@/server/orders/view";

export type OrdersFailure = CheckoutFailure;

const path = (number: string) => `/api/orders/${encodeURIComponent(number)}`;
const orderOf = (b: Record<string, unknown>) =>
  isObject(b.order) && typeof b.order.number === "string"
    ? { order: b.order as unknown as OrderView }
    : undefined;

/** The customer's orders, newest first (the list page, O19). */
export const listOrders = () =>
  run("/api/orders", "GET", undefined, (_s, b) =>
    Array.isArray(b.orders)
      ? { orders: b.orders as OrderSummary[], more: b.more === true }
      : undefined,
  );

/** One of the customer's own orders. */
export const getOrder = (number: string) =>
  run(path(number), "GET", undefined, (_s, b) => orderOf(b));

/** Cancels an order the customer may still cancel; a repeat of their own cancel answers ok again. */
export const cancelOrder = (number: string, body: { reason: CancelReason; note?: string }) =>
  run(`${path(number)}/cancel`, "POST", body, (_s, b) => orderOf(b));

/** Puts the order's lines in the cart. `removed` lists medicines that are no longer sold. */
export const reorder = (number: string) =>
  run(`${path(number)}/reorder`, "POST", {}, (_s, b) => {
    const cart = asCart(b);
    return cart ? { cart: cart as CartView, trimmed: b.trimmed === true } : undefined;
  });

/** The gateway handoff of a prepaid order still awaiting payment (the stored gateway order). */
export const payOrder = payOrderCall;
