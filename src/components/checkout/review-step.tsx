"use client";

/**
 * The checkout's review step (prototype checkout.html section 4): the three choices, each with
 * "Change", the total payable and "Place order". Placing sends only ids, the cart's `rev` and the
 * payable shown (the server compares it and never takes an amount from the browser), with an
 * idempotency key kept in `sessionStorage` per cart rev (the ruling), so a double press, a retry or
 * a reload of this step replays the same order instead of placing a second. One placement is in
 * flight at a time, and once an order comes back the step stays locked (busy) until the browser
 * leaves: a second press or a re-render never places again or opens a second payment.
 *
 * The hand-off: a prepaid order the customer is paying for now, with the server's handoff, goes to
 * `payOnline`, which lands on the order page whatever happens; nothing here reads its outcome, so
 * checkout never says "payment failed" or shows "Pay now" (for `"dismissed"` or `"unconfirmed"`
 * the order page is the truth). Anything else goes to the page's `onPlaced`, which opens the order
 * page: a COD order, and a replay whose method is not the one chosen now. That covers "dismiss,
 * then cash on delivery": a prepaid order keeps its cart (and `rev`) until paid, so the same key is
 * sent and the server replays the first order; the customer lands on its page, and no second order
 * or payment is made.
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
import { formatRupees } from "@/lib/format/rupees";
import type { CartView } from "@/server/cart/service";
import type { CheckoutView } from "@/server/orders/checkout";
import type { OrderView } from "@/server/orders/view";
import { addressSummary } from "./address-step";
import { placeOrder } from "./checkout-api";
import { CHECKOUT_COPY } from "./checkout-copy";
import { PinIcon, CardIcon } from "./checkout-glyphs";
import { LOGIN_HREF } from "./login-href";
import { payOnline } from "./pay-online";
import { MethodSummary } from "./payment-step";
import { RxTag } from "./rx-option";
import type { CheckoutState, Step } from "./stepper";

const C = CHECKOUT_COPY.review;

/** The `sessionStorage` key of the idempotency key (ruling: `{ cartRev, key }`). */
export const CHECKOUT_KEY = "aarv-checkout-v1";
let memoryKey: { cartRev: number; key: string } | null = null;

/** The idempotency key for this cart rev: the stored one while the rev is unchanged, else new. */
function checkoutKey(cartRev: number): string {
  let stored: { cartRev?: unknown; key?: unknown } | null;
  try {
    stored = JSON.parse(sessionStorage.getItem(CHECKOUT_KEY) ?? "null") as typeof stored;
  } catch {
    // Storage blocked or corrupt: the in-memory key still covers a double press and a retry.
    stored = memoryKey;
  }
  if (stored?.cartRev === cartRev && typeof stored.key === "string") return stored.key;
  memoryKey = { cartRev, key: crypto.randomUUID() };
  try {
    sessionStorage.setItem(CHECKOUT_KEY, JSON.stringify(memoryKey));
  } catch {
    // As above.
  }
  return memoryKey.key;
}

/** An order to show on its page (`ROUTES.order`); a prepaid one being paid goes to `payOnline`. */
export type Placed = { order: OrderView };
export type Refused =
  { kind: "price_changed"; cart: CartView; cartRev: number } | { kind: "reload" } | { kind: "rx" };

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

function Row({
  icon,
  label,
  rv,
  change,
  children,
}: {
  icon: React.ReactNode;
  label: string;
  rv: string;
  change: (() => void) | null;
  children: React.ReactNode;
}) {
  const n = ({ addr: 0, rx: 1, pay: 2 } as const)[rv as "addr" | "rx" | "pay"];
  return (
    <div className="review-row">
      <dt>
        {icon}
        {label}
      </dt>
      <dd data-rv={rv}>{children}</dd>
      {change ? (
        <dd className="review-act">
          <button className="link" type="button" onClick={change}>
            {CHECKOUT_COPY.address.change}
            <span className="sr-only"> {C.changeFor[n]}</span>
          </button>
        </dd>
      ) : null}
    </div>
  );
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
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; signIn?: boolean } | null>(null);
  const inFlight = useRef(false);
  const noteEl = useRef<HTMLParagraphElement>(null);
  const address = view.addresses.find((a) => a.id === state.addressId);
  const rx = [...view.rx.saved, ...view.rx.past.map((p) => p.rx)].find(
    (r) => r.id === state.rxId && r.usable,
  );
  const payable = view.cart.totals.payablePaise;
  const prepaid = state.method === "prepaid";

  useEffect(() => {
    if (note) noteEl.current?.focus();
  }, [note]);

  async function place() {
    if (inFlight.current || !state.method) return;
    if (rxNeeded && !rx) return onRefused({ kind: "rx" });
    if (!address) return onRefused({ kind: "reload" });
    inFlight.current = true;
    setBusy(true);
    setNote(null);
    const r = await placeOrder({
      idempotencyKey: checkoutKey(view.cartRev),
      cartRev: view.cartRev,
      expectedPayablePaise: payable,
      addressId: address.id,
      rxId: rxNeeded && rx ? rx.id : null,
      method: state.method,
    });
    if (r.ok) {
      // Stays in flight and busy: the browser is leaving for the payment or the order page.
      if (r.payment && state.method === "prepaid" && r.order.payment.method === "prepaid") {
        void payOnline(r.payment, r.order);
        return;
      }
      return onPlaced({ order: r.order });
    }
    inFlight.current = false;
    setBusy(false);
    if (r.error === "price_changed" && r.cart && r.cartRev !== undefined) {
      setNote({ text: C.priceChanged(formatRupees(r.cart.totals.payablePaise)) });
      return onRefused({ kind: "price_changed", cart: r.cart, cartRev: r.cartRev });
    }
    if (RELOAD.includes(r.error)) return onRefused({ kind: "reload" });
    if (r.error.startsWith("rx_")) return onRefused({ kind: "rx" });
    setNote({ text: NOTES[r.error] ?? C.failed, signIn: r.error === "unauthenticated" });
  }

  return (
    <div className="cstep-body enter" data-body>
      <dl className="review">
        <Row icon={<PinIcon />} label={C.deliverTo} rv="addr" change={() => onChange(1)}>
          {address ? addressSummary(address) : null}
        </Row>
        <Row
          icon={<Icon name="file" />}
          label={C.prescription}
          rv="rx"
          change={rxNeeded ? () => onChange(2) : null}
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
        <Row icon={<CardIcon />} label={C.payment} rv="pay" change={() => onChange(3)}>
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
              {note.signIn ? (
                <>
                  {" "}
                  <Link href={LOGIN_HREF}>{CHECKOUT_COPY.signIn}</Link>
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
