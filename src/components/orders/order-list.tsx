"use client";

/**
 * The order list at /account/orders (prototype account.html `?state=account-orders`, without the
 * tab rail): one `li > a.oitem` row per order in a `ul`, newest first as the API sends them, each a link to the
 * order's page with the number, what was ordered, the day it was placed, the total payable and a
 * status tag. It loads after hydration from `GET /api/orders` (it is per-user, so nothing is on the
 * server). A 401 shows the sign-in panel, whose plain click opens the header's dialog
 * (`openLogin`; a modified click keeps the /login link); any sign-in re-reads the list and moves
 * focus to it. Nothing is said about payment here: the tag is the order's status, and the order's
 * page is the source of truth for what was paid. While the rows show, `useSignedOutWatch` drops
 * them for the sign-in panel when the session ended in another tab or someone else signed in, so
 * no order (and no medicine name) stays on a shared screen. The session is read before the list
 * and the rows wait for it, so the watch's baseline is always the user the rows were read for.
 */
import Link from "next/link";
import { type MouseEvent, useCallback, useEffect, useRef, useState } from "react";
import { openLogin } from "@/components/auth/account-pill";
import { useSignedOutWatch } from "@/components/account/use-signed-out-watch";
import { SIGNED_IN_EVENT } from "@/components/auth/events";
import { fetchSessionState } from "@/components/auth/session-state";
import { announce, clearAnnouncement } from "@/components/feedback/live-region";
import { StatusTag } from "@/components/base/badge";
import { buttonClass } from "@/components/base/button-class";
import { Button } from "@/components/base/button.client";
import { Icon } from "@/components/base/icon";
import { EmptyState } from "@/components/shell/empty-state";
import { ROUTES } from "@/config/routes";
import { formatRupees } from "@/lib/format/rupees";
import type { OrderSummary } from "@/server/orders/view";
import { ORDER_COPY, STATUS_TONE } from "./order-copy";
import { formatIstDate } from "./order-time";
import { listOrders } from "./orders-api";

const C = ORDER_COPY.list;
const LIST_ID = "orders-list";
const FAILED_ID = "orders-failed";
const LOGIN_HREF = `${ROUTES.login}?next=${encodeURIComponent(ROUTES.orders)}`;

type View =
  | { kind: "loading" }
  | { kind: "out" }
  | { kind: "failed" }
  | { kind: "in"; orders: OrderSummary[]; more: boolean };

export function OrderList() {
  const [view, setView] = useState<View>({ kind: "loading" });
  const reading = useRef({ n: 0 });
  /** Set when focus must land in the result of a read (a sign-in, or Try again). */
  const focusList = useRef(false);
  /** Who the rows belong to: the id of the session read that came before the list (null until known). */
  const [userId, setUserId] = useState<string | null>(null);

  /**
   * The session first, then (signed in only) the list, as RxPage does: no rows show before the
   * user id is known, so `useSignedOutWatch` never adopts a different user as its baseline. A
   * failed or slow session read shows the loading line or the failure, never rows.
   */
  const load = useCallback(() => {
    const gen = reading.current;
    const mine = ++gen.n;
    void fetchSessionState().then(async (s) => {
      if (mine !== gen.n) return;
      if (s.state !== "in") return setView({ kind: s.state === "out" ? "out" : "failed" });
      // Without the user's id the list could not tell a user switch from the same user: fail closed.
      if (!s.id) return setView({ kind: "failed" });
      const id = s.id;
      const r = await listOrders();
      if (mine !== gen.n) return; // a newer read, or the page is gone
      if (r.ok) {
        // Another user signed in over the rows: nothing spoken for the first may stay.
        setUserId((was) => {
          if (was !== null && was !== id) clearAnnouncement();
          return id;
        });
        setView({ kind: "in", orders: r.orders, more: r.more });
      } else setView({ kind: r.error === "unauthenticated" ? "out" : "failed" });
    });
  }, []);

  useEffect(() => {
    const gen = reading.current;
    load();
    const onSignedIn = () => {
      focusList.current = true;
      load();
    };
    window.addEventListener(SIGNED_IN_EVENT, onSignedIn);
    return () => {
      window.removeEventListener(SIGNED_IN_EVENT, onSignedIn);
      gen.n++;
    };
  }, [load]);

  const onSignedOut = useCallback(() => {
    reading.current.n++; // an answer still on its way must not bring the rows back
    clearAnnouncement();
    setUserId(null);
    setView({ kind: "out" });
  }, []);
  // A back/forward-cache restore hides the rows until the reload reads them again.
  const onRestore = useCallback(() => {
    reading.current.n++;
    clearAnnouncement();
    setView({ kind: "loading" });
  }, []);
  useSignedOutWatch(onSignedOut, view.kind === "in", userId, onRestore);

  // After a sign-in that brings the list in place of the panel, focus goes to the list: the
  // panel's Sign in is gone, so the dialog would otherwise return focus to the header pill.
  // Try again unmounts its own button, so focus would fall to the page: it lands in the result
  // instead, the list or the failure note. A failure is also spoken, every time it happens.
  useEffect(() => {
    if (view.kind === "failed") announce(C.failed);
    const target = view.kind === "in" ? LIST_ID : view.kind === "failed" ? FAILED_ID : null;
    if (target && focusList.current) {
      focusList.current = false;
      document.getElementById(target)?.focus();
    }
  }, [view]);

  function onSignIn(e: MouseEvent<HTMLAnchorElement>) {
    // A modified or non-primary click keeps the link's own meaning (a new tab of /login).
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    openLogin(ROUTES.orders, { returnFocusId: LIST_ID });
  }

  if (view.kind === "loading") {
    return (
      <p className="co-loading" aria-busy="true">
        {C.loading}
      </p>
    );
  }

  if (view.kind === "out") {
    return (
      <EmptyState
        count="In"
        title={C.signInTitle}
        actions={
          <Link className={buttonClass()} href={LOGIN_HREF} onClick={onSignIn}>
            {C.signIn}
          </Link>
        }
      />
    );
  }

  if (view.kind === "failed") {
    return (
      <div className="ord-msg">
        <p className="note note--bad" id={FAILED_ID} tabIndex={-1}>
          <Icon name="alert" size={22} />
          <span>{C.failed}</span>
        </p>
        <div>
          <Button
            variant="quiet"
            onClick={() => {
              focusList.current = true;
              setView({ kind: "loading" });
              load();
            }}
          >
            {C.retry}
          </Button>
        </div>
      </div>
    );
  }

  if (view.orders.length === 0) {
    return (
      <EmptyState
        count="0"
        title={C.emptyTitle}
        actions={
          <Link className={buttonClass({ variant: "forest", size: "lg" })} href={ROUTES.medicines}>
            {C.browse}
          </Link>
        }
      />
    );
  }

  return (
    <>
      <ul className="olist" id={LIST_ID} tabIndex={-1}>
        {view.orders.map((o) => (
          <li key={o.number}>
            <Link className="oitem" href={ROUTES.order(o.number)}>
              <span className="oitem-main">
                <span className="oitem-no">{o.number}</span>
                <span className="oitem-what">{o.itemsLabel}</span>
                <span className="oitem-when">{C.placed(formatIstDate(o.placedAt))}</span>
              </span>
              <span className="oitem-side">
                <span className="oitem-total">{formatRupees(o.payablePaise)}</span>
                <StatusTag tone={STATUS_TONE[o.status]}>
                  {ORDER_COPY.statusLabel[o.status]}
                </StatusTag>
              </span>
              <Icon name="go" className="i-go" />
            </Link>
          </li>
        ))}
      </ul>
      {view.more ? <p className="olist-more">{C.capped}</p> : null}
    </>
  );
}
