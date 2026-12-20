"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { Icon } from "@/components/base/icon";
import { Rupees } from "@/components/base/rupees";
import { CartLineItem } from "@/components/cart/cart-line";
import { CartSummary } from "@/components/cart/cart-summary";
import { ROUTES } from "@/config/routes";
import type { CheckoutView } from "@/server/orders/checkout";
import { CHECKOUT_COPY as C } from "./checkout-copy";
import { totalsFor, type Method } from "./payment-step";

/** The width at and below which the summary sits above the steps as a toggle (checkout.css). */
const NARROW = "(max-width: 960px)";

/**
 * The checkout's order summary (`.co-aside`, prototype checkout.html): packs, read-only compact
 * lines (a quantity changed here would not reach the page's priced view), the full receipt and
 * "Edit cart". The totals are those of the chosen method (cash on delivery until one is chosen). A group, not an `aside`: inside `main` an `aside` is a nested landmark.
 */
export function OrderSummary({ view, method }: { view: CheckoutView; method: Method | null }) {
  const { lines } = view.cart;
  const totals = totalsFor(view, method);
  const packs = `${totals.packs} ${totals.packs === 1 ? C.pack : C.packs}`;
  const sum = useRef<HTMLDetailsElement>(null);
  // Above the steps on a phone the summary starts as a closed toggle. The toggle is hidden above
  // 960px, so widening (a rotated tablet) must open it again or the total could never be reached.
  useEffect(() => {
    const mq = window.matchMedia?.(NARROW);
    const el = sum.current;
    if (!mq || !el) return;
    if (mq.matches) el.open = false;
    const onChange = (e: { matches: boolean }) => {
      if (!e.matches) el.open = true;
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return (
    <div className="co-aside" role="group" aria-label={C.summaryTitle}>
      <details className="co-sum" ref={sum} open>
        <summary className="co-sum-toggle">
          <span>{C.summaryTitle}</span>
          <b>
            <Rupees paise={totals.payablePaise} />
          </b>
          <Icon name="chev" />
        </summary>
        <div className="receipt">
          <div className="co-items-head">
            <h2 className="h-sub">
              <span className="co-h-text">{C.summaryTitle}</span>{" "}
              <span className="text-xs muted mono">{packs}</span>
            </h2>
            <Link className="link" href={ROUTES.cart}>
              {C.editCart}
            </Link>
          </div>
          <ul className="lines lines--compact lines--static">
            {lines.map((line) => (
              <CartLineItem key={line.slug} line={line} variant="compact" readOnly />
            ))}
          </ul>
          <CartSummary totals={totals} kind="full" />
        </div>
      </details>
    </div>
  );
}
