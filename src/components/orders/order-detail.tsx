"use client";

/**
 * The order page (prototype order.html): the band with the headline for the order's state and the
 * order slip, then the status timeline and the items beside the payment, address and prescription
 * boxes. The order loads after hydration from `GET /api/orders/[number]` (it is
 * per-user, so nothing here is on the server), and the status, payment and what can be done all
 * come from the API's view: nothing is derived from a clock or guessed from the URL.
 *
 * The order page is the source of truth for a payment. After Checkout.js reports a success the
 * server could not confirm, `payOnline` leaves a note in this tab (`pay-attempt.ts`): while the
 * order is still `pending_payment` the page says "Confirming your payment", offers no "Pay now"
 * and never says the payment failed, because the webhook or the reconcile job applies the payment.
 * Without that note an unpaid online order is "Awaiting payment". Cash-on-delivery orders never
 * show payment or refund wording. Re-reading a confirming order, and the actions (Cancel order,
 * Re-order, Pay now), follow in the next part.
 */
import Image from "next/image";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { RxBadge, StatusTag, type StatusTone } from "@/components/base/badge";
import { buttonClass } from "@/components/base/button-class";
import { Button } from "@/components/base/button.client";
import { Icon } from "@/components/base/icon";
import { Rupees } from "@/components/base/rupees";
import { formatMobile } from "@/components/auth/phone";
import { CartSummary } from "@/components/cart/cart-summary";
import { PinIcon } from "@/components/checkout/checkout-glyphs";
import { RxTag } from "@/components/checkout/rx-option";
import { RX_REJECT_REASONS } from "@/components/rx/rx-page-copy";
import { ROUTES } from "@/config/routes";
import { formatRupees } from "@/lib/format/rupees";
import type { OrderView } from "@/server/orders/view";
import { ORDER_COPY as C } from "./order-copy";
import { formatIstDate } from "./order-time";
import { OrderTimeline } from "./order-timeline";
import { getOrder } from "./orders-api";
import { clearConfirming, isConfirming } from "./pay-attempt";

type Load =
  | { kind: "loading" }
  | { kind: "ready"; order: OrderView; confirming: boolean }
  | { kind: "not_found" }
  | { kind: "signed_out" }
  | { kind: "failed" };

type Head = { title: string; sub: string };

const rxNeeded = (o: OrderView) => o.timeline.some((s) => s.key === "rx");
const prepaid = (o: OrderView) => o.payment.method === "prepaid";

function headOf(o: OrderView, confirming: boolean): Head {
  const amount = formatRupees(o.totals.payablePaise);
  const at = (key: string) => o.timeline.find((s) => s.key === key)?.at ?? null;
  switch (o.status) {
    case "pending_payment":
      return confirming ? C.head.confirming : C.head.awaitingPayment;
    case "placed":
      return rxNeeded(o) ? C.head.rx : C.head.placed;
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
      return {
        title: C.head.delivered.title,
        sub: when ? C.head.delivered.sub(formatIstDate(when)) : "",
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
      return { title: h.title, sub };
    }
  }
}

const TAG: Record<OrderView["status"], StatusTone> = {
  pending_payment: "wait",
  placed: "wait",
  on_hold: "hold",
  confirmed: "ok",
  packed: "ok",
  shipped: "ok",
  delivered: "done",
  cancelled: "off",
};

function paymentTag(o: OrderView, confirming: boolean): { tone: StatusTone; label: string } {
  const P = C.payment;
  if (!prepaid(o)) return { tone: o.status === "delivered" ? "ok" : "wait", label: P.cod };
  switch (o.payment.status) {
    case "paid":
      return { tone: "ok", label: P.paid };
    case "refund_pending":
      return { tone: "off", label: P.refunding };
    case "refunded":
      return { tone: "off", label: P.refunded };
    default:
      // Cancelled before the payment was confirmed: money may have been taken, so never "not charged".
      if (o.status === "cancelled") return { tone: "off", label: P.notConfirmed };
      return { tone: "wait", label: confirming ? P.confirming : P.awaiting };
  }
}

function paymentNote(o: OrderView, confirming: boolean): string | null {
  const P = C.payment;
  if (!prepaid(o)) {
    return o.status === "cancelled" || o.status === "delivered"
      ? null
      : P.codNote(formatRupees(o.totals.payablePaise));
  }
  if (o.payment.status === "paid") {
    const open = o.status === "placed" || o.status === "on_hold";
    return P.paidNote + (open && rxNeeded(o) ? P.paidRefundNote : "");
  }
  if (o.payment.status === "pending" && o.status === "pending_payment") {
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
            <p className="line-pack">{l.packLabel}</p>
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
            <RxTag rx={rx} />
          </span>
          {rx.status === "rejected" ? (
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
  const headline = useRef<HTMLHeadingElement>(null);

  const reading = useRef({ n: 0 });
  const fetchOrder = useCallback(
    (quiet: boolean) => {
      if (!number) return;
      const gen = reading.current;
      const mine = ++gen.n;
      void getOrder(number).then((r) => {
        if (mine !== gen.n) return; // a newer read, or the page is gone
        if (r.ok) {
          const confirming =
            r.order.status === "pending_payment" && prepaid(r.order) && isConfirming(number);
          if (r.order.status !== "pending_payment") clearConfirming(number);
          setLoad({ kind: "ready", order: r.order, confirming });
        } else if (r.error === "not_found") setLoad({ kind: "not_found" });
        else if (r.error === "unauthenticated") setLoad({ kind: "signed_out" });
        else if (!quiet) setLoad({ kind: "failed" });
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
          <Message title={C.failed}>
            <Button
              variant="forest"
              onClick={() => {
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
                    {C.hold.body}
                    {prepaid(order) ? C.hold.safe : C.hold.codNext}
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
                  <StatusTag tone={TAG[order.status]}>{C.statusLabel[order.status]}</StatusTag>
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
                <CartSummary totals={order.totals} kind="full" />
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
                {shipped ? <p className="why">{C.actions.shippedWhy}</p> : null}
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

/** A title and its way out, for the pages that have no order to show. */
function Message({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="ord-msg">
      <h2 className="h-title">{title}</h2>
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
