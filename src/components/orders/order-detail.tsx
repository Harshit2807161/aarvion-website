"use client";

/**
 * The order page (prototype order.html): the band with the headline for the order's state and the
 * order slip, then the status timeline and the items beside the payment, address and prescription
 * boxes and the actions. The order loads after hydration from `GET /api/orders/[number]` (it is
 * per-user, so nothing here is on the server), and the status, payment and what can be done all
 * come from the API's view: nothing is derived from a clock or guessed from the URL.
 *
 * The order page is the source of truth for a payment. After Checkout.js reports a success the
 * server could not confirm, `payOnline` leaves a note in this tab (`pay-attempt.ts`): while the
 * order is still `pending_payment` the page says "Confirming your payment", offers no "Pay now"
 * and never says the payment failed, re-reading the order every few seconds for two minutes (then
 * "Check again"), because the webhook or the reconcile job applies the payment. Without that note
 * an unpaid online order is "Awaiting payment" with "Pay now", which reuses the order's stored
 * gateway order. Cash-on-delivery orders never show payment or refund wording.
 *
 * Cancel opens `CancelDialog`; closing it without cancelling returns focus to the Cancel order button,
 * and a cancelled order replaces the page's order and moves focus to the headline. Re-order puts
 * the lines in the cart and says what did not fit. The notes under the actions are spoken through
 * `announce()` once; none of them is a live region (live-region.tsx owns the page's one).
 *
 * The page shows a delivery name, address, phone and a patient name, so it follows the account
 * pages' privacy rules: the session is read with the order and its user id is required (none:
 * the failure note), `useSignedOutWatch` replaces the order with the sign-in message when the session
 * ends elsewhere or another shopper signs in, and a page restored from the back/forward cache (Back
 * after Sign out) drops the order at once and reloads.
 */
import Image from "next/image";
import Link from "next/link";
import { useParams } from "next/navigation";
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RxBadge, StatusTag, type StatusTone } from "@/components/base/badge";
import { buttonClass } from "@/components/base/button-class";
import { Button } from "@/components/base/button.client";
import { Icon } from "@/components/base/icon";
import { Rupees } from "@/components/base/rupees";
import { useSignedOutWatch } from "@/components/account/use-signed-out-watch";
import { formatMobile } from "@/components/auth/phone";
import { fetchSessionState } from "@/components/auth/session-state";
import { CartSummary } from "@/components/cart/cart-summary";
import { PinIcon } from "@/components/checkout/checkout-glyphs";
import { payOnline } from "@/components/checkout/pay-online";
import { RxTag } from "@/components/checkout/rx-option";
import { CART_COPY } from "@/components/cart/cart-copy";
import { announce, clearAnnouncement } from "@/components/feedback/live-region";
import { RX_REJECT_REASONS } from "@/components/rx/rx-page-copy";
import { ROUTES } from "@/config/routes";
import { cartStore } from "@/lib/cart/store";
import { packDisplay } from "@/lib/catalogue/pack";
import { formatRupees } from "@/lib/format/rupees";
import { stripsOf } from "@/server/orders/rules";
import type { OrderView } from "@/server/orders/view";
import { CancelDialog } from "./cancel-dialog";
import { notifyClause, ORDER_COPY as C, STATUS_TONE, unpaidRejected } from "./order-copy";
import { formatIstDate, formatIstStamp } from "./order-time";
import { OrderTimeline } from "./order-timeline";
import { getOrder, payOrder, reorder } from "./orders-api";
import { clearConfirming, isConfirming, wasTried } from "./pay-attempt";

type Load =
  | { kind: "loading" }
  | { kind: "ready"; order: OrderView; confirming: boolean }
  | { kind: "not_found" }
  | { kind: "signed_out" }
  | { kind: "failed" };

/** How often a confirming payment is re-read, and how many times before "Check again". */
export const POLL_MS = 5_000;
export const POLL_MAX = 24;

type Head = { title: string; sub: string };

const rxNeeded = (o: OrderView) => o.timeline.some((s) => s.key === "rx");
const prepaid = (o: OrderView) => o.payment.method === "prepaid";
/** A rejected prescription cancelled it (`RX_REJECTED_CANCEL_REASON`, owner 2026-12-19). */
const rxRejected = (o: OrderView) =>
  o.status === "cancelled" && o.cancel?.reason === "prescription_rejected";

/**
 * This tab opened the gateway for the order and the server still has no payment recorded for it:
 * the payment did not go through, as far as anyone knows yet (V2 m2). A late UPI capture may still
 * arrive, so the words never claim no money was taken. Never while a sent payment is confirming.
 */
const payFailed = (o: OrderView, confirming: boolean) =>
  !confirming &&
  o.status === "pending_payment" &&
  prepaid(o) &&
  o.payment.status === "pending" &&
  wasTried(o.number);

/** An approved return, and where the customer's money is, as far as the order records it. */
function returned(o: OrderView, settled: boolean): string {
  const R = C.head.returned;
  const amount = formatRupees(o.totals.payablePaise);
  let money: string;
  if (prepaid(o)) money = (o.payment.status === "refunded" ? R.refunded : R.refunding)(amount);
  else if (settled) money = R.cashBack;
  else money = o.payment.codCollected ? R.cashDue(amount) : R.cashDueUnrecorded;
  return `${R.lead} ${money}`;
}

/** The receipt's name for the total: payable only while it is, paid only when money was taken. */
function totalLabel(o: OrderView, confirming: boolean): string | undefined {
  const P = C.payment;
  if (prepaid(o) ? o.payment.status !== "pending" : o.payment.codCollected) return P.amountPaid;
  const over = o.status === "cancelled" || o.status === "delivered";
  return over || confirming || unpaidRejected(o) ? P.orderTotal : undefined;
}

function headOf(o: OrderView, confirming: boolean): Head {
  const amount = formatRupees(o.totals.payablePaise);
  const at = (key: string) => o.timeline.find((s) => s.key === key)?.at ?? null;
  switch (o.status) {
    case "pending_payment":
      // Before any payment wording: an order on a rejected prescription can't be paid for.
      if (unpaidRejected(o)) return C.head.rxRejectedUnpaid;
      if (confirming) return C.head.confirming;
      return payFailed(o, confirming) ? C.head.payFailed : C.head.awaitingPayment;
    case "placed": {
      if (!rxNeeded(o)) return C.head.placed;
      const clause = notifyClause(o.notify);
      return {
        title: C.head.rx.title,
        sub: `${C.head.rx.sub} ${clause ?? C.head.rx.subNoMessage}`,
      };
    }
    case "on_hold":
      return C.head.hold;
    case "confirmed":
      return C.head.confirmed;
    case "packed":
      return C.head.packed;
    case "shipped": {
      const when = at("shipped");
      const courier = o.timeline.find((s) => s.key === "shipped")?.shipment?.courier ?? null;
      return {
        title: C.head.shipped.title,
        sub: C.head.shipped.sub(when ? formatIstDate(when) : null, courier),
      };
    }
    case "delivered": {
      const when = at("delivered");
      const sub = when ? C.head.delivered.sub(formatIstDate(when)) : "";
      return {
        title: C.head.delivered.title,
        sub: o.return ? `${sub} ${returned(o, o.return.settled)}`.trim() : sub,
      };
    }
    case "cancelled": {
      const h = C.head.cancelled;
      // "Nothing was charged" only for cash on delivery. A prepaid order that is not confirmed paid
      // may still have taken money (an unconfirmed payment, or a late UPI one the webhook has not
      // applied yet), so it says what the cancel dialog says.
      let sub: string = h.nothingCharged;
      if (prepaid(o)) {
        if (o.payment.status === "refunded") sub = h.refunded(amount);
        else if (o.payment.status === "pending") sub = h.maybePaid;
        else sub = h.refunding(amount);
      }
      return { title: h.title, sub: rxRejected(o) ? `${h.rxRejected} ${sub}` : sub };
    }
  }
}

function paymentTag(o: OrderView, confirming: boolean): { tone: StatusTone; label: string } {
  const P = C.payment;
  if (!prepaid(o)) {
    if (o.status === "delivered" && o.payment.codCollected)
      return { tone: "ok", label: P.paidCash };
    return { tone: o.status === "delivered" ? "ok" : "wait", label: P.cod };
  }
  switch (o.payment.status) {
    case "paid":
      return { tone: "ok", label: P.paid };
    case "refund_pending":
      // On hold the refund only waits: it starts if the order is cancelled.
      if (o.status === "on_hold") return { tone: "ok", label: P.paid };
      return { tone: "off", label: P.refunding };
    case "refunded":
      return { tone: "off", label: P.refunded };
    default:
      // Cancelled before the payment was confirmed: money may have been taken, so never "not charged".
      if (o.status === "cancelled" || unpaidRejected(o))
        return { tone: "off", label: P.notConfirmed };
      return { tone: "wait", label: confirming ? P.confirming : P.awaiting };
  }
}

function paymentNote(o: OrderView, confirming: boolean): string | null {
  const P = C.payment;
  if (!prepaid(o)) {
    if (o.status === "delivered" && o.payment.codCollected) {
      return P.paidCashNote(formatRupees(o.totals.payablePaise));
    }
    return o.status === "cancelled" || o.status === "delivered"
      ? null
      : P.codNote(formatRupees(o.totals.payablePaise));
  }
  if (o.payment.status === "paid") {
    const open = o.status === "placed" || o.status === "on_hold";
    return P.paidNote + (open && rxNeeded(o) ? P.paidRefundNote : "");
  }
  if (o.payment.status === "pending" && o.status === "pending_payment") {
    if (unpaidRejected(o)) return null;
    return confirming ? P.confirmingNote : P.unpaidNote;
  }
  return null;
}

function Lines({ order }: { order: OrderView }) {
  return (
    <ul className="lines lines--compact lines--static">
      {order.lines.map((l) => (
        <li className="line" key={l.slug}>
          <span className="well" aria-hidden="true">
            <Image
              src={l.image.src}
              alt=""
              width={l.image.width}
              height={l.image.height}
              sizes="60px"
            />
          </span>
          <div className="line-main">
            <h3 className="line-name">
              {l.name}
              {l.rxRequired && <RxBadge />}
            </h3>
            <p className="line-pack">{packDisplay(l, stripsOf(l))}</p>
          </div>
          <p className="line-price">
            <s className="mrp">
              <span className="sr-only">{C.line.mrp}</span>
              <Rupees paise={l.mrpPaise * l.qty} />
            </s>{" "}
            <b className="price mono">
              <span className="sr-only">{C.line.youPay}</span>
              <Rupees paise={l.unitPaise * l.qty} />
            </b>
            {l.qty > 1 && (
              <span className="each mono">
                <Rupees paise={l.unitPaise} /> {CART_COPY.each}
              </span>
            )}
          </p>
          <p className="line-ctl line-qty">
            {C.line.qty} <b>{l.qty}</b>
          </p>
        </li>
      ))}
    </ul>
  );
}

function RxBox({ order }: { order: OrderView }) {
  const rx = order.rx;
  // Rejected now, but approved when it counted: the timeline says so, and this box must agree.
  const withdrawn =
    rx?.status === "rejected" && order.timeline.some((s) => s.key === "rx" && s.rx === "approved");
  const sent = order.status === "shipped" || order.status === "delivered";
  return (
    <div className="box">
      <h3>
        <Icon name="file" />
        {C.rx.heading}
      </h3>
      {!rx ? (
        rxNeeded(order) ? null : (
          <p>{C.rx.none}</p>
        )
      ) : (
        <>
          <p>
            {C.rx.patient} <b>{rx.patientName}</b>
          </p>
          <span>
            {withdrawn ? <StatusTag tone="ok">{C.rx.approvedHere}</StatusTag> : <RxTag rx={rx} />}
          </span>
          {withdrawn ? (
            <p className="opt-why">
              <Icon name="info" size={18} />
              <span>
                {C.rx.withdrawn} {sent ? C.rx.notAffected : C.rx.noNewOrders}
              </span>
            </p>
          ) : rx.status === "rejected" ? (
            <p className="opt-why">
              <Icon name="alert" size={18} />
              <span>{RX_REJECT_REASONS[rx.rejection?.reason ?? "other"]}</span>
            </p>
          ) : null}
          {order.status === "placed" && rx.status === "under_review" ? (
            <p className="opt-why">
              <Icon name="clock" size={18} />
              <span>{C.rx.matching}</span>
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

export function OrderDetail() {
  const params = useParams<{ number?: string | string[] }>();
  const raw = params?.number;
  const number = Array.isArray(raw) ? raw[0] : raw;
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  /** What is on screen now, for answers that arrive later (a cancel after a sign-out). */
  const shownLoad = useRef(load);
  useEffect(() => {
    shownLoad.current = load;
  });
  const [polls, setPolls] = useState(0);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [busy, setBusy] = useState<"pay" | "reorder" | null>(null);
  const [note, setNote] = useState<{ text: string; cart?: boolean } | null>(null);
  const headline = useRef<HTMLHeadingElement>(null);
  // Where focus goes when the cancel dialog closes: back to the Cancel order button that opened it
  // (a click does not focus a button in Safari and Firefox, so the dialog is told where), or to the
  // headline when that button is gone (the order was cancelled, or can no longer be).
  const cancelButton = useRef<HTMLButtonElement>(null);
  const afterDialog = useMemo(
    () =>
      ({
        get current() {
          return cancelButton.current ?? headline.current;
        },
      }) as RefObject<HTMLElement | null>,
    [],
  );

  const reading = useRef({ n: 0 });
  /** Whose order is on screen: the session's user id read with it. */
  const [owner, setOwner] = useState<string | null>(null);
  // Try again unmounts its own button: focus lands in the result (the headline, or the failure
  // message), and every failure is spoken, a second one included.
  const focusResult = useRef(false);
  useEffect(() => {
    if (load.kind === "failed") announce(C.failed);
    if (!focusResult.current || load.kind === "loading") return;
    focusResult.current = false;
    if (load.kind === "ready") headline.current?.focus();
    else document.getElementById("order-failed")?.focus();
  }, [load]);
  const fetchOrder = useCallback(
    (quiet: boolean) => {
      if (!number) return;
      const gen = reading.current;
      const mine = ++gen.n;
      void Promise.all([fetchSessionState(), getOrder(number)]).then(([s, r]) => {
        if (mine !== gen.n) return; // a newer read, or the page is gone
        if (s.state === "out") return setLoad({ kind: "signed_out" });
        if (!r.ok) {
          if (r.error === "not_found") setLoad({ kind: "not_found" });
          else if (r.error === "unauthenticated") setLoad({ kind: "signed_out" });
          else if (!quiet) setLoad({ kind: "failed" });
          return;
        }
        // Without the user's id the watch could not tell another shopper: show nothing (fail closed).
        if (s.state !== "in" || !s.id) {
          if (!quiet) setLoad({ kind: "failed" });
          return;
        }
        setOwner(s.id);
        const confirming =
          r.order.status === "pending_payment" && prepaid(r.order) && isConfirming(number);
        if (r.order.status !== "pending_payment") clearConfirming(number);
        setLoad({ kind: "ready", order: r.order, confirming });
      });
    },
    [number],
  );

  useEffect(() => {
    const gen = reading.current;
    fetchOrder(false);
    return () => {
      gen.n++;
    };
  }, [fetchOrder]);

  // The session ended elsewhere or someone else signed in: no address or patient name may stay.
  const onSignedOut = useCallback(() => {
    reading.current.n++;
    setCancelOpen(false);
    clearAnnouncement();
    setOwner(null);
    setLoad({ kind: "signed_out" });
  }, []);
  const onRestore = useCallback(() => {
    reading.current.n++;
    setCancelOpen(false);
    clearAnnouncement();
    setLoad({ kind: "loading" });
  }, []);
  useSignedOutWatch(onSignedOut, load.kind === "ready", owner, onRestore);

  // A payment that is being confirmed: look again every few seconds, for a while. A hidden tab does
  // not look (and does not use up the tries); it looks once as soon as it is visible again.
  const confirming = load.kind === "ready" && load.confirming;
  useEffect(() => {
    if (!confirming || polls >= POLL_MAX || !number) return;
    let live = true;
    let looking = false;
    async function look() {
      if (looking || !number) return;
      looking = true;
      const r = await getOrder(number);
      looking = false;
      if (!live) return;
      if (r.ok && r.order.status !== "pending_payment") {
        clearConfirming(number);
        setLoad({ kind: "ready", order: r.order, confirming: false });
        if (r.order.status === "placed") announce(C.paid);
      } else setPolls((p) => p + 1);
    }
    const timer = setTimeout(() => {
      if (!document.hidden) void look();
    }, POLL_MS);
    const onVisible = () => {
      if (document.hidden) return;
      clearTimeout(timer);
      void look();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [confirming, polls, number]);

  const view: Load = number ? load : { kind: "not_found" };
  if (view.kind === "loading") {
    return (
      <OrderShell
        body={
          <p className="co-loading" aria-busy="true">
            {C.loading}
          </p>
        }
      />
    );
  }
  if (view.kind === "not_found") {
    return (
      <OrderShell
        body={
          <Message title={C.notFound}>
            <Link className={buttonClass({ variant: "forest" })} href={ROUTES.orders}>
              {C.notFoundLink}
            </Link>
          </Message>
        }
      />
    );
  }
  if (view.kind === "signed_out") {
    const next = encodeURIComponent(number ? ROUTES.order(number) : ROUTES.orders);
    return (
      <OrderShell
        body={
          <Message title={C.signIn}>
            <Link
              className={buttonClass({ variant: "forest" })}
              href={`${ROUTES.login}?next=${next}`}
            >
              {C.signInLink}
            </Link>
          </Message>
        }
      />
    );
  }
  if (view.kind === "failed") {
    return (
      <OrderShell
        body={
          <Message title={C.failed} id="order-failed">
            <Button
              variant="forest"
              onClick={() => {
                focusResult.current = true;
                setLoad({ kind: "loading" });
                fetchOrder(false);
              }}
            >
              {C.retry}
            </Button>
          </Message>
        }
      />
    );
  }

  const { order } = view;
  const head = headOf(order, view.confirming);
  const tag = paymentTag(order, view.confirming);
  const pnote = paymentNote(order, view.confirming);
  const shipped = order.status === "shipped";
  const hold = order.status === "on_hold";
  const amount = formatRupees(order.totals.payablePaise);

  /** A note under the actions, spoken once through the page's one live region (not a live region itself). */
  function say(text: string, cart = false) {
    setNote({ text, cart });
    announce(text);
  }

  async function startPay() {
    if (busy) return;
    setBusy("pay");
    setNote(null);
    const r = await payOrder(order.number);
    if (r.ok) {
      // payOnline lands on this page again whatever happens; the button stays busy until then.
      void Promise.resolve()
        .then(() => payOnline(r.payment, { number: order.number }))
        .catch(() => setBusy(null));
      return;
    }
    setBusy(null);
    if (r.error === "not_payable") {
      say(C.actions.notPayable);
      fetchOrder(true);
    } else say(C.actions.payFailed);
  }

  async function startReorder() {
    if (busy) return;
    setBusy("reorder");
    setNote(null);
    const r = await reorder(order.number);
    setBusy(null);
    if (!r.ok) return say(C.actions.reorderFailed);
    void cartStore.signIn();
    const parts: string[] = [C.actions.reordered];
    if (r.trimmed) parts.push(C.actions.reorderTrimmed);
    if (r.cart.removed.length > 0) parts.push(C.actions.reorderRemoved);
    say(parts.join(" "), true);
  }

  return (
    <>
      <section className="band" data-ground="forest" aria-labelledby="ord-title">
        <div className="wrap band-in band-order">
          <div className="band-in">
            <Link className="band-back" href={ROUTES.orders}>
              <Icon name="back" size={18} />
              <span>{C.back}</span>
            </Link>
            <h1 className="band-title" id="ord-title" tabIndex={-1} ref={headline}>
              {head.title}
            </h1>
            <p className="band-sub">{head.sub}</p>
          </div>
          <div className="slip">
            <p className="slip-label">
              <span>{C.orderNumber}</span>
            </p>
            <p className="slip-no">
              <span className="dm">{order.number}</span>
            </p>
            <p className="slip-meta">
              <span>{formatIstDate(order.placedAt)}</span>
              <span className="mono">{C.packs(order.totals.packs)}</span>
              <span className="mono">{amount}</span>
            </p>
          </div>
        </div>
      </section>
      <div className="work">
        <div className="work-in">
          <div className="ord-grid">
            <div className="ord-main">
              {hold ? (
                <div className="note note--hold">
                  <Icon name="alert" size={22} />
                  <div>
                    <b>{C.hold.lead}</b>{" "}
                    {order.rx?.rejection ? RX_REJECT_REASONS[order.rx.rejection.reason] + " " : ""}
                    {C.hold.contact}{" "}
                    {C.hold.ends(
                      order.holdEndsAt ? formatIstStamp(order.holdEndsAt) : null,
                      prepaid(order),
                    )}{" "}
                    {C.hold.again}
                    <div className="note-actions">
                      <Link
                        className={buttonClass({ variant: "forest", size: "sm" })}
                        href={ROUTES.contact}
                      >
                        {C.hold.contactLink}
                      </Link>
                      {order.canCancel ? (
                        <Button
                          ref={cancelButton}
                          variant="quiet"
                          size="sm"
                          aria-haspopup="dialog"
                          onClick={() => setCancelOpen(true)}
                        >
                          {C.actions.cancel}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </div>
              ) : null}
              {rxRejected(order) ? (
                <div className="note note--hold">
                  <Icon name="alert" size={22} />
                  <div>
                    <b>{C.rxRejected.lead}</b>{" "}
                    {order.rx?.rejection && order.rx.rejection.reason !== "other"
                      ? RX_REJECT_REASONS[order.rx.rejection.reason] + " "
                      : ""}
                    {C.rxRejected.again}
                    <div className="note-actions">
                      <Link
                        className={buttonClass({ variant: "forest", size: "sm" })}
                        href={ROUTES.uploadRx}
                      >
                        {C.actions.uploadRx}
                      </Link>
                    </div>
                  </div>
                </div>
              ) : null}
              <section className="panel" aria-labelledby="st-title">
                <div className="panel-head">
                  <h2 className="h-title" id="st-title">
                    {C.status.heading}
                  </h2>
                  {unpaidRejected(order) ? (
                    <StatusTag tone="hold">{C.status.rxRejected}</StatusTag>
                  ) : (
                    <StatusTag tone={STATUS_TONE[order.status]}>
                      {C.statusLabel[order.status]}
                    </StatusTag>
                  )}
                </div>
                <OrderTimeline order={order} confirming={view.confirming} />
              </section>
              <section className="panel" aria-labelledby="it-title">
                <div className="panel-head">
                  <h2 className="h-title" id="it-title">
                    {C.items}
                  </h2>
                  <span className="small muted mono">{C.packs(order.totals.packs)}</span>
                </div>
                <Lines order={order} />
              </section>
            </div>
            <div className="ord-aside" role="group" aria-label={C.details}>
              <div className="receipt">
                <div className="receipt-head">
                  <h2 className="h-sub">{C.payment.heading}</h2>
                  <StatusTag tone={tag.tone}>{tag.label}</StatusTag>
                </div>
                <CartSummary
                  totals={order.totals}
                  kind="full"
                  totalLabel={totalLabel(order, view.confirming)}
                />
                {pnote ? <p className="receipt-note">{pnote}</p> : null}
              </div>
              <div className="box">
                <h3>
                  <PinIcon />
                  {C.address.heading}
                </h3>
                <address>
                  <b>{order.address.name}</b>
                  <br />
                  {order.address.line1}, {order.address.line2}
                  {order.address.landmark ? (
                    <>
                      <br />
                      {order.address.landmark}
                    </>
                  ) : null}
                  <br />
                  {order.address.city}, {order.address.state} {order.address.pincode}
                  <br />
                  {C.address.mobile}{" "}
                  <span className="mono">{formatMobile(order.address.mobile)}</span>
                </address>
              </div>
              <RxBox order={order} />
              <div className="actions-list">
                {order.canPay && !view.confirming ? (
                  <Button
                    variant="forest"
                    block
                    busy={busy === "pay" && C.actions.paying}
                    onClick={() => void startPay()}
                  >
                    {C.actions.pay}
                  </Button>
                ) : null}
                {view.confirming && polls >= POLL_MAX ? (
                  <Button
                    variant="quiet"
                    block
                    onClick={() => {
                      setPolls(0);
                      fetchOrder(true);
                    }}
                  >
                    {C.actions.checkAgain}
                  </Button>
                ) : null}
                <Button
                  variant="quiet"
                  block
                  busy={busy === "reorder" && C.actions.reordering}
                  onClick={() => void startReorder()}
                >
                  {C.actions.reorder}
                </Button>
                {order.canCancel && !hold ? (
                  <>
                    <Button
                      ref={cancelButton}
                      variant="danger-quiet"
                      block
                      aria-haspopup="dialog"
                      onClick={() => setCancelOpen(true)}
                    >
                      {C.actions.cancel}
                    </Button>
                    <p className="why">{C.actions.cancelWhy}</p>
                  </>
                ) : null}
                {shipped ? <p className="why">{C.actions.shippedWhy}</p> : null}
                {order.status === "packed" ? (
                  <p className="why">
                    {C.actions.packedWhy}{" "}
                    <Link className="link" href={ROUTES.contact}>
                      {C.actions.help}
                    </Link>
                  </p>
                ) : null}
                {note ? (
                  <p className="why">
                    {note.text}{" "}
                    {note.cart ? (
                      <Link className="link" href={ROUTES.cart}>
                        {C.actions.viewCart}
                      </Link>
                    ) : null}
                  </p>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      </div>
      {order.canCancel || cancelOpen ? (
        <CancelDialog
          order={order}
          open={cancelOpen}
          onOpenChange={setCancelOpen}
          returnFocusTo={afterDialog}
          onCancelled={(o) => {
            // Only over the order still on screen: never after the page signed out or was hidden.
            const l = shownLoad.current;
            if (l.kind !== "ready" || l.order.number !== o.number) return;
            setLoad({ kind: "ready", order: o, confirming: false });
            clearConfirming(o.number);
            announce(
              C.cancel.done +
                (o.payment.method === "prepaid" && o.payment.status !== "pending"
                  ? C.cancel.doneRefund
                  : ""),
            );
            requestAnimationFrame(() => headline.current?.focus());
          }}
          onRefused={() => fetchOrder(true)}
        />
      ) : null}
    </>
  );
}

/** A title and its way out, for the pages that have no order to show. */
function Message({
  title,
  id,
  children,
}: {
  title: string;
  /** Makes the title focusable, for a message that focus moves to. */
  id?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="ord-msg">
      <h2 className="h-title" id={id} tabIndex={id ? -1 : undefined}>
        {title}
      </h2>
      {children}
    </div>
  );
}

/** The page frame around a message (loading, not found, signed out, failed). */
function OrderShell({ body }: { body: React.ReactNode }) {
  return (
    <>
      <section className="band" data-ground="forest">
        <div className="wrap band-in">
          <h1 className="band-title">{C.title}</h1>
        </div>
      </section>
      <div className="work">
        <div className="work-in">{body}</div>
      </div>
    </>
  );
}
