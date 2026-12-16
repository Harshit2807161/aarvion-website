"use client";

import { useState, useSyncExternalStore } from "react";
import { Button } from "@/components/base/button.client";
import { verifyPayment } from "@/components/checkout/checkout-api";
import { ROUTES } from "@/config/routes";

/**
 * The dev pay page's buttons. Pay records a captured fake payment and reports it to
 * `/api/payments/verify`, as Checkout.js's success handler does; Fail records a failed one and,
 * like Razorpay (which calls no handler on a failure), verifies nothing. Both then open the order.
 * Both are disabled until the component has mounted.
 */
export function PayButtons({
  gatewayOrderId,
  number,
  go = (url) => window.location.assign(url),
}: {
  gatewayOrderId: string;
  number: string;
  /** Navigation, for tests. */
  go?: (url: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  // The page is server-rendered: until React has attached the handlers a click would be lost, so
  // the buttons stay disabled until this has mounted (the e2e steps wait for them to be enabled).
  // (`false` on the server and in the first client render, `true` once hydrated.)
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const [error, setError] = useState<string | null>(null);

  async function pay(outcome: "captured" | "failed") {
    setBusy(true);
    setError(null);
    const res = await fetch("/dev/pay", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gatewayOrderId, outcome }),
    }).catch(() => null);
    if (!res?.ok) {
      setBusy(false);
      setError(`The test payment failed (${res?.status ?? "network"}).`);
      return;
    }
    if (outcome === "captured") {
      const { paymentId, signature } = (await res.json()) as {
        paymentId: string;
        signature: string;
      };
      await verifyPayment({ number, gatewayOrderId, paymentId, signature });
    }
    go(ROUTES.order(number));
  }

  return (
    <>
      <div className="cstep-actions">
        <Button
          variant="forest"
          size="lg"
          disabled={busy || !mounted}
          onClick={() => void pay("captured")}
        >
          Pay
        </Button>
        <Button
          variant="danger-quiet"
          size="lg"
          disabled={busy || !mounted}
          onClick={() => void pay("failed")}
        >
          Fail
        </Button>
      </div>
      {error ? <p className="note note--bad">{error}</p> : null}
    </>
  );
}
