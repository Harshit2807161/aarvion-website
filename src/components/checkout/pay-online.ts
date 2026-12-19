/**
 * Hands a prepaid order to the payment gateway. With the fake gateway (key id `"fake"`, dev and
 * e2e only) the browser goes to `/dev/pay/<gatewayOrderId>`, which pays or fails it and then
 * verifies, as Checkout.js would. Otherwise Razorpay's Checkout.js is injected (once, and only now:
 * it is never in a first-load chunk) and opened for the order. Its success callback is reported to
 * `POST /api/payments/verify`, which re-checks the payment with the gateway; either way the
 * customer then lands on the order page, which shows the result. Closing the window lands there too,
 * where "Pay now" tries again if it is still unpaid. Nothing is logged: payment ids are the
 * customer's.
 *
 * Callers allow one payment at a time per order (one submit in flight): two concurrent calls open two
 * Checkout.js windows. The order page is the source of truth for paid or unpaid; the outcome only
 * says what this tab saw, see `PayOutcome`.
 */
import { ROUTES } from "@/config/routes";
import type { GatewayHandoff } from "@/server/orders/place";
import { markConfirming, markTried } from "@/components/orders/pay-attempt";
import { type VerifyBody, verifyPayment } from "./checkout-api";

export const CHECKOUT_JS = "https://checkout.razorpay.com/v1/checkout.js";
/**
 * What `payOnline` saw before it sent the browser to the order page:
 *
 * - `"paid"`: the server verified the payment and applied it.
 * - `"dismissed"`: the customer closed the Checkout.js window. Not confirmed paid (a UPI payment
 *   can still complete after the window closes); the order page shows the real state, and offers
 *   "Pay now" only while the order is still unpaid.
 * - `"failed"`: no success callback came, so nothing was taken: Checkout.js did not load (a
 *   payment Razorpay declines stays inside its window, which the customer then closes).
 * - `"unconfirmed"`: Razorpay reported success, so money may have been taken, but the server did
 *   not answer paid. That is every non-success verify: 503 `gateway_unavailable`, 429
 *   `rate_limited` or a network error (each retried once after a short wait), 401, and every
 *   refusal (`bad_signature`, `payment_not_captured`, `payment_mismatch`,
 *   `online_payments_disabled`, `not_found`; not retried). The order page, the webhook and the
 *   reconcile job settle it or refund it. Callers must never say "payment failed" or offer
 *   "Pay now" for it: they go to the order page, which shows the real state.
 */
export type PayOutcome = "paid" | "dismissed" | "failed" | "unconfirmed";

/** Transient verify refusals, retried once after `retryDelayMs`; the others are not retried. */
const RETRYABLE = new Set(["gateway_unavailable", "rate_limited", "network"]);
/** The wait before that one retry: the reply's `retryAfterSec`, at most 5 s; 2 s without one. */
const RETRY_CAP_MS = 5_000;
const RETRY_DEFAULT_MS = 2_000;
const retryDelayMs = (retryAfterSec?: number) =>
  retryAfterSec === undefined || !Number.isFinite(retryAfterSec) || retryAfterSec < 0
    ? RETRY_DEFAULT_MS
    : Math.min(retryAfterSec * 1000, RETRY_CAP_MS);

type RazorpaySuccess = {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
};
type RazorpayCtor = new (options: {
  key: string;
  order_id: string;
  amount: number;
  currency: "INR";
  name: string;
  handler(r: RazorpaySuccess): void;
  modal: { ondismiss(): void };
}) => { open(): void };

let go: (url: string) => void = (url) => window.location.assign(url);
let sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms));
let loading: Promise<RazorpayCtor> | null = null;

/** Tests only: forget the loaded script, navigate through `nav` and wait through `wait` instead. */
export function resetPayOnlineForTests(
  nav: (url: string) => void,
  wait?: (ms: number) => Promise<void>,
): void {
  go = nav;
  if (wait) sleep = wait;
  loading = null;
}

/**
 * Verifies a Checkout.js success, retrying once when the refusal is transient. Never `"failed"`:
 * after Razorpay's success anything but paid is `"unconfirmed"` (money may have been taken).
 */
async function confirm(body: VerifyBody): Promise<PayOutcome> {
  let v = await verifyPayment(body);
  if (!v.ok && RETRYABLE.has(v.error)) {
    await sleep(retryDelayMs(v.retryAfterSec));
    v = await verifyPayment(body);
  }
  return v.ok ? "paid" : "unconfirmed";
}

/** Injects Checkout.js once; a failed load is removed and forgotten, so the next press tries again. */
function loadCheckoutJs(): Promise<RazorpayCtor> {
  return (loading ??= new Promise<RazorpayCtor>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = CHECKOUT_JS;
    s.async = true;
    s.onload = () => {
      const R = (window as unknown as { Razorpay?: RazorpayCtor }).Razorpay;
      if (R) resolve(R);
      else reject(new Error("no Razorpay"));
    };
    s.onerror = () => {
      s.remove();
      reject(new Error("load"));
    };
    document.head.append(s);
  }).catch((err: unknown) => {
    loading = null;
    throw err;
  }));
}

/**
 * Pays `order` through `handoff`. Resolves after sending the browser to the order page, with what
 * happened (`PayOutcome`). With the fake key it only leaves for the dev page, so it never resolves.
 */
export function payOnline(handoff: GatewayHandoff, order: { number: string }): Promise<PayOutcome> {
  const orderPage = ROUTES.order(order.number);
  // Back on the order page, an order still unpaid then says the payment did not go through.
  markTried(order.number);
  if (handoff.keyId === "fake") {
    const q = new URLSearchParams({ number: order.number });
    go(`/dev/pay/${encodeURIComponent(handoff.gatewayOrderId)}?${q}`);
    return new Promise(() => {});
  }
  const land = (outcome: PayOutcome) => {
    // The order page reads this: an unconfirmed payment shows "confirming", never "Pay now".
    if (outcome === "unconfirmed") markConfirming(order.number);
    go(orderPage);
    return outcome;
  };
  return loadCheckoutJs().then(
    (Razorpay) =>
      new Promise<PayOutcome>((resolve) => {
        new Razorpay({
          key: handoff.keyId,
          order_id: handoff.gatewayOrderId,
          amount: handoff.amountPaise,
          currency: "INR",
          name: "Aarvion Pharmaceuticals",
          handler: (r) => {
            void confirm({
              number: order.number,
              gatewayOrderId: r.razorpay_order_id,
              paymentId: r.razorpay_payment_id,
              signature: r.razorpay_signature,
            }).then((outcome) => resolve(land(outcome)));
          },
          modal: { ondismiss: () => resolve(land("dismissed")) },
        }).open();
      }),
    () => land("failed"),
  );
}
