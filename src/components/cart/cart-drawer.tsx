"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { type MouseEvent, type RefObject, useEffect, useRef, useState } from "react";
import { buttonClass } from "@/components/base/button-class";
import { Overlay } from "@/components/overlay/overlay";
import { ROUTES } from "@/config/routes";
import { cartCount } from "@/lib/cart/cart";
import { cartStore } from "@/lib/cart/store";
import { useCartLines } from "@/lib/cart/use-cart-lines";
import { useCartView } from "@/lib/cart/use-cart-view";
import { CART_COPY } from "./cart-copy";
import { readKnown } from "./cart-known";
import { CartLineItem } from "./cart-line";
import { CartLoading } from "./cart-page-loader";
import { CheckoutLink, PendingLine, type KnownProduct } from "./cart-page-parts";
import { CartSummary } from "./cart-summary";
import { useCartSession, useRemoveFocus } from "./use-cart-surface";

const D = CART_COPY.drawer;
const S = CART_COPY.summary;
/** `CartPill`'s id (a literal there, so first-load code exports nothing more for it). */
const CART_PILL_ID = "cart-pill";
const packs = (n: number) => `${n} ${n === 1 ? S.pack : S.packs}`;

export type CartDrawerProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The header pill: focus returns there on close (a mouse click does not focus it on Safari). */
  returnFocusTo: RefObject<HTMLElement | null>;
  /** The cached catalogue's name and Rx flag per slug, so a row not priced yet shows its name (K7-M4); read from `withStoreChrome`'s JSON block when not given. */
  known?: Readonly<Record<string, KnownProduct>>;
};

/**
 * The cart drawer (the prototype's `#cart-drawer`): `Overlay variant="side"`, a bottom sheet
 * below 640px. Loaded on the pill's first plain click (`loadCartDrawer`) and kept mounted after,
 * so the session check below runs once. It follows /cart's rules through the shared hooks: a
 * stored guest cart is priced on open, "Loading your cart…" shows while the cart may still be a
 * signed-in one (one bounded check, never stuck), and after a Remove focus goes to the next line's
 * Remove, else the previous one's, else the empty state's link. Lines are in cart order (no Rx
 * groups); one the server has not priced yet is a compact `PendingLine` named from `known` (the
 * cached catalogue's JSON block from `withStoreChrome`), else by its slug. Changes speak through
 * `announce()` only: the page's one live region stays outside the dialog, and Radix leaves
 * `aria-live` elements unhidden while it is open.
 */
export function CartDrawer({ open, onOpenChange, returnFocusTo, known: given }: CartDrawerProps) {
  const [known] = useState(() => given ?? readKnown());
  const lines = useCartLines();
  const { lines: priced, totals, updating } = useCartView();
  const count = cartCount(lines);
  const { mode, signedIn, loading } = useCartSession(count);

  // Price on every open (the quote is debounced, so this and the hook's mount call make one).
  useEffect(() => {
    if (open) cartStore.price();
  }, [open]);

  // Leaving the page (a link in the drawer, or Back) closes it; the first render is not a change.
  const pathname = usePathname();
  const shownOn = useRef(pathname);
  useEffect(() => {
    if (shownOn.current === pathname) return;
    shownOn.current = pathname;
    onOpenChange(false);
  }, [pathname, onOpenChange]);

  const facts = new Map(priced.map((l) => [l.slug, l]));
  const order = Object.keys(lines);
  const bodyRef = useRef<HTMLDivElement>(null);
  const emptyRef = useRef<HTMLAnchorElement>(null);
  const onRemoveClick = useRemoveFocus(order, bodyRef, emptyRef);
  const close = () => onOpenChange(false);
  // A plain click on Checkout closes the drawer first: a guest's goes on to the sign-in dialog.
  const onFootClick = (e: MouseEvent<HTMLElement>) => {
    const plain = e.button === 0 && !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey);
    if (plain && (e.target as Element).closest("[data-checkout]")) close();
  };

  const hasLines = !loading && count > 0;
  return (
    <Overlay
      open={open}
      onOpenChange={onOpenChange}
      variant="side"
      title={CART_COPY.page.title}
      count={loading ? null : packs(count)}
      closeLabel={D.close}
      returnFocusTo={returnFocusTo}
      footer={
        hasLines ? (
          <div className="cart-drawer-foot" onClickCapture={onFootClick}>
            {priced.length === 0 ? (
              <p className="sum-updating">{S.updating}</p>
            ) : (
              <CartSummary totals={totals} kind="mini" updating={updating} />
            )}
            <div className="sheet-actions">
              <Link
                className={buttonClass({ variant: "quiet" })}
                href={ROUTES.cart}
                onClick={close}
              >
                {D.viewCart}
              </Link>
              <CheckoutLink
                signedIn={signedIn}
                checkSession={mode === "unknown"}
                returnFocusId={CART_PILL_ID}
                className={buttonClass({ variant: "forest" })}
              >
                {CART_COPY.page.checkout}
              </CheckoutLink>
            </div>
          </div>
        ) : null
      }
    >
      <div ref={bodyRef} onClickCapture={onRemoveClick}>
        {loading ? (
          <CartLoading />
        ) : hasLines ? (
          <ul className="lines lines--compact">
            {order.map((slug) => {
              const line = facts.get(slug);
              return line ? (
                <CartLineItem key={slug} line={line} variant="compact" heading="h3" />
              ) : (
                <PendingLine
                  key={slug}
                  slug={slug}
                  qty={lines[slug]!}
                  known={known[slug]}
                  compact
                />
              );
            })}
          </ul>
        ) : (
          // `EmptyState`'s markup in its compact form (h3 under the drawer's h2), kept here so the
          // first-load `EmptyState` does not grow for a drawer-only variant.
          <div className="empty empty--compact">
            <div className="well--empty" aria-hidden="true">
              <span className="well-count dm">0</span>
            </div>
            <h3>{CART_COPY.page.emptyTitle}</h3>
            <p>{D.emptyBody}</p>
            <div className="empty-actions">
              <Link
                ref={emptyRef}
                className={buttonClass({ variant: "forest" })}
                href={ROUTES.medicines}
                onClick={close}
              >
                {D.browse}
              </Link>
            </div>
          </div>
        )}
      </div>
    </Overlay>
  );
}
