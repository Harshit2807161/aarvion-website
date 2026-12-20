"use client";

/**
 * The checkout's review step (prototype checkout.html section 4): the three choices, each with
 * "Change", the total payable and "Place order". Placing sends only ids, the cart's `rev` and the
 * payable shown (the server compares it and never takes an amount from the browser).
 *
 * The idempotency key is kept in `sessionStorage` per cart rev and per set of choices (address,
 * prescription or none, method): an identical retry, a double press or a reload replays the same
 * order, and changed choices place a new one (the server replays whatever order holds a key, so a
 * key must never outlive the choices it was made for). A replay of an order that has since been
 * cancelled drops that key and places once more with a fresh one (once only).
 *
 * One placement at a time, through the flow's `placement` lock, which outlives this step: while an
 * order is being placed, and after it is handed off, Place stays busy, the Change buttons and the
 * rail are disabled, and the flow ignores step moves, so a press, a re-render or a remount never
 * places again or opens a second payment.
 *
 * The hand-off: a prepaid order the customer is paying for now (chosen prepaid, order prepaid, a
 * handoff, and still on this step) goes to `payOnline`, which lands on the order page whatever
 * happens; nothing here reads its outcome, so checkout never says "payment failed" or shows
 * "Pay now" (for `"dismissed"` or `"unconfirmed"` the order page is the truth), and if it throws
 * or rejects the order page opens anyway. Any throw before the hand-off releases the lock and shows
 * the generic note. Anything else goes to the page's `onPlaced`, which opens the order
 * page: a COD order, a replay whose method differs, or a reply that arrives after a re-read moved
 * the flow off this step (a payment is never opened from another step).
 *
 * What the server refuses goes back to the page (`onRefused`): a changed price hands over the
 * fresh cart (the page updates the summary) and says the new total here; a changed cart, address,
 * COD limit or online switch asks for a re-read, whose reconcile returns to the first step whose
 * choice is gone; a prescription problem returns to step 2. Anything else is a focused note here,
 * and pressing again replays the same key. The pharmacist sentence shows only when the order needs
 * a prescription, and its refund half only while online payments are on.
 */
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/base/button.client";
import { Icon } from "@/components/base/icon";
import { packDisplay } from "@/lib/catalogue/pack";
import { formatRupees } from "@/lib/format/rupees";
import type { CartView } from "@/server/cart/service";
import type { CartTotals } from "@/server/catalogue/cart-totals";
import { saleUnit } from "@/server/catalogue/pricing";
import type { CheckoutView } from "@/server/orders/checkout";
import type { OrderView } from "@/server/orders/view";
import { addressSummary } from "./address-step";
import { placeOrder } from "./checkout-api";
import { CHECKOUT_COPY } from "./checkout-copy";
import { useCheckoutFlow } from "./checkout-flow";
import { checkoutKey, choiceOf, dropKey } from "./checkout-key";
import { PinIcon, CardIcon } from "./checkout-glyphs";
import { ROUTES } from "@/config/routes";
import { LOGIN_HREF } from "./login-href";
import { payOnline } from "./pay-online";
import { MethodSummary, totalsFor } from "./payment-step";
import { RxTag } from "./rx-option";
import type { CheckoutState, Step } from "./stepper";

const C = CHECKOUT_COPY.review;

/** An order to show on its page (`ROUTES.order`); a prepaid one being paid goes to `payOnline`. */
export type Placed = { order: OrderView };
export type Refused =
  | {
      kind: "price_changed";
      cart: CartView;
      cartRev: number;
      prepaidTotals: CartTotals | null;
    }
  | { kind: "reload" }
  | { kind: "rx" };

const RELOAD = [
  "cart_changed",
  "cart_empty",
  "address_not_found",
  "cod_limit",
  "online_payments_disabled",
];
const NOTES: Record<string, string> = {
  gateway_unavailable: C.gateway,
  rate_limited: C.tooOften,
  unauthenticated: C.signedOut,
};

const ROW = { addr: 0, rx: 1, pay: 2 } as const;

function Row({
  icon,
  label,
  rv,
  change,
  locked,
  children,
}: {
  icon: React.ReactNode;
  label: string;
  rv: keyof typeof ROW;
  change: (() => void) | null;
  /** An order is being placed or handed off: Change is disabled. */
  locked: boolean;
  children: React.ReactNode;
}) {
  const n = ROW[rv];
  return (
    <div className="review-row">
      <dt>
        {icon}
        {label}
      </dt>
      <dd data-rv={rv}>{children}</dd>
      {change ? (
        <dd className="review-act">
          <button className="link" type="button" onClick={change} disabled={locked}>
            {CHECKOUT_COPY.address.change}
            <span className="sr-only"> {C.changeFor[n]}</span>
          </button>
        </dd>
      ) : null}
    </div>
  );
}

/**
 * The lines of `now` that are not what `was` showed, in words: "Bemptor-R40: Pack of 2 strips (30
 * tablets), ₹910 each". Said beside Place order, because on a phone the summary is a closed toggle.
 */
function changedLines(was: CartView, now: CartView): string[] {
  const text = (l: CartView["lines"][number]) =>
    C.lineNow(l.name, packDisplay(l), formatRupees(saleUnit(l).unitPaise));
  const shown = new Set(was.lines.map(text));
  return now.lines.map(text).filter((t) => !shown.has(t));
}

export function ReviewStep({
  view,
  state,
  rxNeeded,
  onPlaced,
  onRefused,
  onChange,
}: {
  view: CheckoutView;
  state: CheckoutState;
  rxNeeded: boolean;
  onPlaced(placed: Placed): void;
  onRefused(refused: Refused): void;
  /** "Change" on a row: go back to that step. */
  onChange(step: Step): void;
}) {
  const { placement } = useCheckoutFlow();
  const busy = placement.locked;
  const [note, setNote] = useState<{
    text: string;
    signIn?: boolean;
    /** The earlier order that was just found paid. */
    order?: string;
    /** The lines whose pack or price changed, as they are now. */
    changed?: readonly string[];
  } | null>(null);
  const noteEl = useRef<HTMLParagraphElement>(null);
  const address = view.addresses.find((a) => a.id === state.addressId);
  const rx = [...view.rx.saved, ...view.rx.past.map((p) => p.rx)].find(
    (r) => r.id === state.rxId && r.usable,
  );
  const payable = totalsFor(view, state.method).payablePaise;
  const prepaid = state.method === "prepaid";

  useEffect(() => {
    if (note) noteEl.current?.focus();
  }, [note]);

  async function place() {
    const method = state.method;
    if (placement.locked || !method) return;
    if (rxNeeded && !rx) return onRefused({ kind: "rx" });
    if (!address) return onRefused({ kind: "reload" });
    if (!placement.begin()) return;
    setNote(null);
    const rxId = rxNeeded && rx ? rx.id : null;
    const choice = choiceOf(address.id, rxId, method);
    const send = () =>
      placeOrder({
        idempotencyKey: checkoutKey(view.cartRev, choice),
        cartRev: view.cartRev,
        expectedPayablePaise: payable,
        expectedPacks: view.cart.lines.map((l) => l.packLabel),
        addressId: address.id,
        rxId,
        method,
      });
    // Everything from here to the hand-off runs under the lock: any throw releases it and shows
    // the generic note, so the step can never be left busy with no way out.
    let handed = false;
    try {
      let r = await send();
      if (r.ok && r.replay && r.order.status === "cancelled") {
        // The key's order was cancelled since (by the customer or the unpaid-order expiry): this
        // cart is being ordered again, so once only, with a fresh key.
        dropKey(view.cartRev, choice);
        r = await send();
      }
      if (r.ok) {
        const order = r.order;
        const handoff =
          r.payment &&
          method === "prepaid" &&
          order.payment.method === "prepaid" &&
          placement.stepNow() === 4
            ? r.payment
            : null;
        placement.handOff();
        handed = true;
        if (handoff) {
          // A throw inside payOnline, synchronous or not, becomes a rejection: the order page.
          void Promise.resolve()
            .then(() => payOnline(handoff, order))
            .catch(() => onPlaced({ order }));
          return;
        }
        return onPlaced({ order });
      }
      placement.release();
      if (r.error === "price_changed" && r.cart && r.cartRev !== undefined) {
        const prepaidTotals = r.prepaidTotals ?? null;
        const now = (method === "prepaid" && prepaidTotals) || r.cart.totals;
        const changed = changedLines(view.cart, r.cart);
        if (now === prepaidTotals && changed.length > 0) changed.push(C.linesBeforeOnline);
        setNote({ text: C.priceChanged(formatRupees(now.payablePaise)), changed });
        return onRefused({
          kind: "price_changed",
          cart: r.cart,
          cartRev: r.cartRev,
          prepaidTotals,
        });
      }
      // An earlier unpaid order of this cart was just found paid: say so and link it, so the
      // shopper does not refill the cart and pay twice.
      if (r.error === "earlier_order_paid" && r.orderNumber) {
        setNote({ text: C.earlierPaid, order: r.orderNumber });
        return;
      }
      if (RELOAD.includes(r.error)) return onRefused({ kind: "reload" });
      if (r.error.startsWith("rx_")) return onRefused({ kind: "rx" });
      setNote({ text: NOTES[r.error] ?? C.failed, signIn: r.error === "unauthenticated" });
    } catch {
      if (handed) return;
      placement.release();
      setNote({ text: C.failed });
    }
  }

  return (
    <div className="cstep-body enter" data-body>
      <dl className="review">
        <Row
          icon={<PinIcon />}
          label={C.deliverTo}
          rv="addr"
          change={() => onChange(1)}
          locked={busy}
        >
          {address ? addressSummary(address) : null}
        </Row>
        <Row
          icon={<Icon name="file" />}
          label={C.prescription}
          rv="rx"
          change={rxNeeded ? () => onChange(2) : null}
          locked={busy}
        >
          {!rxNeeded ? (
            CHECKOUT_COPY.noRx
          ) : rx ? (
            <>
              <b>{rx.patientName}</b>
              <br />
              <RxTag rx={rx} />
            </>
          ) : null}
        </Row>
        <Row
          icon={<CardIcon />}
          label={C.payment}
          rv="pay"
          change={() => onChange(3)}
          locked={busy}
        >
          {state.method ? <MethodSummary method={state.method} /> : null}
        </Row>
      </dl>
      <div className="place">
        <p className="place-total">
          <span>
            {C.total} <small>{C.totalNote}</small>
          </span>
          <b className="mono dm">{formatRupees(payable)}</b>
        </p>
        {note ? (
          <p className="note note--bad" ref={noteEl} tabIndex={-1}>
            <Icon name="alert" size={22} />
            <span>
              {note.text}
              {note.changed?.map((line) => (
                <span key={line} className="note-line">
                  {line}
                </span>
              ))}
              {note.signIn ? (
                <>
                  {" "}
                  <Link href={LOGIN_HREF}>{CHECKOUT_COPY.signIn}</Link>
                </>
              ) : null}
              {note.order ? (
                <>
                  {" "}
                  <Link href={ROUTES.order(note.order)}>{C.earlierPaidLink(note.order)}</Link>
                </>
              ) : null}
            </span>
          </p>
        ) : null}
        <Button
          variant="forest"
          size="lg"
          block
          busy={busy ? (prepaid ? C.opening : C.placing) : false}
          onClick={() => void place()}
        >
          {C.place}
        </Button>
        {rxNeeded ? (
          <p className="xs muted">
            {C.note}
            {view.payment.onlineEnabled ? C.noteRefund : null}
          </p>
        ) : null}
      </div>
    </div>
  );
}
