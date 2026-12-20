"use client";

import { type MouseEvent, type ReactNode, type Ref, useEffect, useRef, useState } from "react";
import { RxBadge } from "@/components/base/badge";
import { Icon } from "@/components/base/icon";
import { openLogin } from "@/components/auth/account-pill";
import { fetchSessionState } from "@/components/auth/session-state";
import { announce } from "@/components/feedback/live-region";
import { toast } from "@/components/feedback/toast";
import { ROUTES } from "@/config/routes";
import { cartStore, type CartIssue } from "@/lib/cart/store";
import { cartBusy, cartSettled } from "@/lib/cart/user-mode";
import { cx } from "@/lib/cx";
import { CART_COPY } from "./cart-copy";
import { issueSentence } from "./cart-issues";
import { TrashIcon } from "./cart-line";

/** The pieces of the /cart page (`CartPage` composes them). Lazy with the page: never first-load code. */

const P = CART_COPY.page;

/** What the cached catalogue says about a product: a name and the Rx flag, never a price. */
export type KnownProduct = { name: string; rx: boolean };

/** One row of a group: a priced `CartLineItem` or a `PendingLine`. */
export type Row = { slug: string; rx: boolean; node: ReactNode };

const guestCheckout = `${ROUTES.login}?next=${encodeURIComponent(ROUTES.checkout)}`;

/** A line the server has not priced yet: the name if the catalogue knows it, the quantity and a working Remove, so packs that count toward the cap can always go. `compact` (the drawer) drops the Remove text, as `CartLineItem` does. */
export function PendingLine({
  slug,
  qty,
  known,
  compact = false,
}: {
  slug: string;
  qty: number;
  known?: KnownProduct;
  compact?: boolean;
}) {
  const name = known?.name ?? slug;
  return (
    <li className="line line--pending" data-slug={slug}>
      <span className="well" aria-hidden="true" />
      <div className="line-main">
        <h3 className="line-name">
          {name}
          {known?.rx !== false && <RxBadge />}
        </h3>
        <p className="line-qty">
          {P.qty} <b>{qty}</b>
        </p>
      </div>
      <p className="line-price">
        <span className="line-pending">{P.pricePending}</span>
      </p>
      <div className="line-ctl">
        <button
          type="button"
          className="line-remove"
          data-remove
          aria-label={CART_COPY.removeFrom(name)}
          onClick={() => {
            cartStore.dispatch({ type: "remove", slug });
            announce(CART_COPY.removed(name));
          }}
        >
          <TrashIcon />
          {!compact && <span>{CART_COPY.remove}</span>}
        </button>
      </div>
    </li>
  );
}

/** A group of lines with the prototype's `.group-head` (the Rx group carries the Rx mark). */
export function Group({
  id,
  title,
  rows,
  children,
}: {
  id: string;
  title: string;
  rows: Row[];
  children?: ReactNode;
}) {
  return (
    <section aria-labelledby={id}>
      <header className="group-head">
        {id === "g-rx" && <RxBadge size="lg" />}
        <h2 id={id} tabIndex={-1}>
          {title} <span className="count">{P.medicines(rows.length)}</span>
        </h2>
        {children}
      </header>
      <ul className="lines">{rows.map((r) => r.node)}</ul>
    </section>
  );
}

/**
 * Checkout: signed in, a link to it; otherwise to /login?next=/checkout, whose plain click opens the
 * sign-in dialog. With `checkSession` (the store has not learnt who is signed in yet) a plain click
 * asks the session first and goes straight to /checkout for someone already signed in. The sign-in
 * dialog returns focus to the element with id `returnFocusId` (the drawer passes the cart pill's,
 * since the drawer has closed by then), else to the account pill. `onLeave` runs just before the
 * page or the dialog takes over.
 *
 * /checkout is a full page load: it would abort the cart request in flight and drop the ones queued
 * behind it. So while the server may not hold the cart shown (`cartBusy`) a plain click waits, busy,
 * and goes only once it does. If a change failed or the wait timed out it stays here, with the cart
 * as the server has it and a toast that says why.
 */
export function CheckoutLink({
  signedIn,
  checkSession = false,
  returnFocusId,
  className,
  tabIndex,
  anchorRef,
  onLeave,
  children,
}: {
  signedIn: boolean;
  checkSession?: boolean;
  returnFocusId?: string;
  className: string;
  tabIndex?: number;
  anchorRef?: Ref<HTMLAnchorElement>;
  onLeave?: () => void;
  children: ReactNode;
}) {
  const [waiting, setWaiting] = useState(false);
  const held = useRef(false); // a click is being answered: a second one does nothing more
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  const login = () => {
    onLeave?.();
    openLogin(ROUTES.checkout, { returnFocusId });
  };
  async function go() {
    if (cartBusy()) {
      setWaiting(true);
      announce(P.checkoutWaiting);
      let issue: CartIssue = { kind: "sync_failed" };
      const off = cartStore.onIssue((i) => (issue = i));
      const settled = await cartSettled();
      off();
      if (!shown.current) return; // the drawer was closed, or the cart emptied: stay here
      setWaiting(false);
      if (!settled) return toast(issueSentence(issue), { icon: "alert" });
    }
    onLeave?.();
    window.location.assign(ROUTES.checkout);
  }
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (held.current) return e.preventDefault();
    if (signedIn && !cartBusy()) return onLeave?.(); // the browser follows the link
    e.preventDefault();
    if (!signedIn && !checkSession) return login();
    held.current = true;
    void (async () => {
      if (signedIn || (await fetchSessionState()).state === "in") await go();
      else login();
    })().finally(() => (held.current = false));
  };
  // A plain <a>: /checkout is pending until phase O, so it is not prefetched.
  return (
    <a
      ref={anchorRef}
      className={cx(className, waiting && "is-busy")}
      aria-busy={waiting || undefined}
      aria-disabled={waiting || undefined}
      href={signedIn ? ROUTES.checkout : guestCheckout}
      tabIndex={tabIndex}
      onClick={onClick}
      data-checkout
    >
      {waiting ? (
        <>
          <span className="spin" aria-hidden="true" />
          {P.checkoutWaiting}
        </>
      ) : (
        children
      )}
    </a>
  );
}

/** The receipt's notes: cash on delivery only while online payments are off (ruling); the prototype's online-payment and refund lines once they are on. */
export function ReceiptNotes({ onlinePayments }: { onlinePayments: boolean }) {
  if (!onlinePayments) {
    return (
      <p className="receipt-note">
        <Icon name="cash" />
        <span>{P.codNote}</span>
      </p>
    );
  }
  return (
    <>
      <p className="receipt-note">
        <Icon name="cash" />
        <span>{P.onlineNote}</span>
      </p>
      <p className="receipt-note">
        <Icon name="shield" />
        <span>{P.refundNote}</span>
      </p>
    </>
  );
}
