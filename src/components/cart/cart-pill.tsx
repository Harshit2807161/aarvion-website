"use client";

import Link from "next/link";
import { lazy, type MouseEvent, Suspense, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/base/icon";
import { announce } from "@/components/feedback/live-region";
import { ROUTES } from "@/config/routes";
import { cartCount } from "@/lib/cart/cart";
import { cartStore } from "@/lib/cart/store";
import { useCartLines, useCartPending } from "@/lib/cart/use-cart-lines";
import { CART_SENTENCES } from "./cart-sentences";

// The drawer loads through the CartSync chunk's `import()`, which first-load code already has, so
// the pill adds no chunk-list entry of its own (cart-sync.tsx re-exports `loadCartDrawer`).
const load = () => import("./cart-sync").then((m) => m.loadCartDrawer());
// If the chunk cannot load, the click goes to /cart instead, through a promise that never settles,
// so React has no error to throw while the page leaves.
const CartDrawer = lazy(() =>
  load().catch(() => new Promise<never>(() => location.assign(ROUTES.cart))),
);

/**
 * The Suspense fallback while the drawer's chunk loads on the first click (K7-M1): the pill is
 * `aria-busy` (pressed in header.css) and, if it takes over 300 ms, says "Opening cart…".
 */
function Opening() {
  useEffect(() => {
    const pill = document.getElementById("cart-pill");
    pill?.setAttribute("aria-busy", "true");
    const slow = setTimeout(announce, 300, CART_SENTENCES.opening);
    return () => {
      clearTimeout(slow);
      pill?.removeAttribute("aria-busy");
    };
  }, []);
  return null;
}

/**
 * The header Cart pill, fed by the session cart. The link carries the full name ("Cart, 3 packs")
 * and the visible count is aria-hidden; changes are spoken by CartControl through the live region.
 * The count bumps (transform only; header.css drops it under reduced motion) when the cart
 * changes, but not for the stored cart that appears after hydration.
 *
 * A plain primary click opens the cart drawer instead of leaving the page; the drawer loads on
 * the first open (`loadCartDrawer`), never with the page (no hover prefetch: its 28 B went to the
 * busy feedback below, to keep 300 B of ratchet room). A
 * modified or non-primary click, and any click on /cart itself, follows the link; if the chunk
 * fails to load, the click goes to /cart. Keep this trigger small: it is first-load code.
 */
export function CartPill() {
  const count = cartCount(useCartLines());
  // A signed-in cart still loading is named just "Cart", with no count, never "empty" (V2 m1).
  const pending = useCartPending();
  const countRef = useRef<HTMLSpanElement>(null);
  const ref = useRef<HTMLAnchorElement>(null);
  // undefined until the first open: only then is the drawer mounted (and its chunk loaded).
  const [open, setOpen] = useState<boolean>();

  function onClick(e: MouseEvent<HTMLAnchorElement>) {
    if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (location.pathname === ROUTES.cart) return;
    e.preventDefault();
    setOpen(true);
  }

  useEffect(
    () =>
      cartStore.subscribe(() => {
        const el = countRef.current;
        if (!el) return;
        el.classList.remove("bump");
        void el.offsetWidth; // restart the animation on rapid taps
        el.classList.add("bump");
      }),
    [],
  );

  return (
    <>
      <Link
        ref={ref}
        id="cart-pill" // the drawer's Checkout returns sign-in focus here (CART_PILL_ID)
        className="sh-btn sh-cart"
        href={ROUTES.cart}
        onClick={onClick}
        aria-label={
          pending
            ? "Cart"
            : count === 0
              ? "Cart, empty"
              : `Cart, ${count} ${count === 1 ? "pack" : "packs"}`
        }
      >
        <Icon name="cart" />
        <span className="cart-label">Cart</span>
        {/* The count is spoken through the link's aria-label ("Cart, 2 packs"); this span is only
            the picture of it. Its digits are CSS generated content from data-count (header.css), so
            they are not DOM text that must appear in the name (WCAG 2.5.3). */}
        <span
          ref={countRef}
          className="cart-count"
          data-count={pending ? "" : count}
          // No badge rather than a wrong "0"; hidden, not removed, so the pill keeps its width.
          style={pending ? { visibility: "hidden" } : undefined}
          aria-hidden="true"
          onAnimationEnd={(e) => e.currentTarget.classList.remove("bump")}
        />
      </Link>
      {open != null && (
        <Suspense fallback={<Opening />}>
          <CartDrawer open={open} onOpenChange={setOpen} returnFocusTo={ref} />
        </Suspense>
      )}
    </>
  );
}
