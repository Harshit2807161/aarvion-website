/**
 * Hands a prepaid order to the payment gateway. With the fake gateway (key id `"fake"`, dev and
 * e2e only) the browser goes to `/dev/pay/<gatewayOrderId>`, which pays or fails it and then
 * verifies, as Checkout.js would. Otherwise Razorpay's Checkout.js is injected (once, and only now:
 * it is never in a first-load chunk) and opened for the order. Its success callback is reported to
 * `POST /api/payments/verify`, which re-checks the payment with the gateway; either way the
 * customer then lands on the order page, which shows the result. Closing the window lands there too,
 * where "Pay now" tries again. Nothing is logged: payment ids are the customer's.
 */
import { ROUTES } from "@/config/routes";
import type { GatewayHandoff } from "@/server/orders/place";
import { verifyPayment } from "./checkout-api";

export const CHECKOUT_JS = "https://checkout.razorpay.com/v1/checkout.js";
export type PayOutcome = "paid" | "dismissed" | "failed";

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
let loading: Promise<RazorpayCtor> | null = null;

/** Tests only: forget the loaded script and navigate through `nav` instead. */
export function resetPayOnlineForTests(nav: (url: string) => void): void {
  go = nav;
  loading = null;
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
 * happened. With the fake key it only leaves for the dev page, so it never resolves.
 */
export function payOnline(handoff: GatewayHandoff, order: { number: string }): Promise<PayOutcome> {
  const orderPage = ROUTES.order(order.number);
  if (handoff.keyId === "fake") {
    const q = new URLSearchParams({ number: order.number });
    go(`/dev/pay/${encodeURIComponent(handoff.gatewayOrderId)}?${q}`);
    return new Promise(() => {});
  }
  const land = (outcome: PayOutcome) => {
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
            void verifyPayment({
              number: order.number,
              gatewayOrderId: r.razorpay_order_id,
              paymentId: r.razorpay_payment_id,
              signature: r.razorpay_signature,
            }).then((v) => resolve(land(v.ok ? "paid" : "failed")));
          },
          modal: { ondismiss: () => resolve(land("dismissed")) },
        }).open();
      }),
    () => land("failed"),
  );
}
