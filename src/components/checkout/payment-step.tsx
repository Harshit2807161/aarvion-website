"use client";

/**
 * The checkout's payment step body (prototype checkout.html section 3). With online payments on:
 * "Pay online" (preselected, with the refund line) and "Cash on delivery", which is disabled over
 * the COD limit with the reason tied to it. With them off, cash on delivery is the only method and
 * nothing names UPI, cards or refunds; over the limit the order cannot be placed at all, so the step
 * says so and offers no Continue (the customer removes packs in the cart). The server enforces the
 * same rules (`cod_limit`, `online_payments_disabled`).
 */
import { useEffect, useState } from "react";
import { Button } from "@/components/base/button.client";
import { Icon } from "@/components/base/icon";
import { formatRupees } from "@/lib/format/rupees";
import type { CartTotals } from "@/server/catalogue/cart-totals";
import type { CheckoutView } from "@/server/orders/checkout";
import { CHECKOUT_COPY } from "./checkout-copy";
import { CardIcon } from "./checkout-glyphs";

const C = CHECKOUT_COPY.pay;
export type Method = "cod" | "prepaid";

/** The server's totals for the method: its prepaid ones for an order paid online, else the cart's. */
export function totalsFor(view: CheckoutView, method: Method | null): CartTotals {
  return (method === "prepaid" && view.payment.prepaidTotals) || view.cart.totals;
}

/** The done step's summary and the review row's text for a method. */
export function MethodSummary({ method }: { method: Method }) {
  return method === "prepaid" ? (
    <>
      <b>{C.online}</b>
      {C.onlineMeans}
    </>
  ) : (
    <b>{C.cod}</b>
  );
}

export function PaymentStep({
  payment,
  payablePaise,
  chosen = null,
  onPicked,
  onChosen,
}: {
  payment: CheckoutView["payment"];
  payablePaise: number;
  /** The method already chosen (coming back to this step). */
  chosen?: Method | null;
  /** The option selected now, the preselected one included, so the summary shows its total. */
  onPicked?(method: Method | null): void;
  onChosen(method: Method): void;
}) {
  const online = payment.onlineEnabled;
  const codOk = payment.cod.allowed;
  const allowed = (m: Method | null) => (m === "prepaid" ? online : m === "cod" && codOk);
  const [picked, setPicked] = useState<Method | null>(() =>
    allowed(chosen) ? chosen : online ? "prepaid" : codOk ? "cod" : null,
  );
  useEffect(() => onPicked?.(picked), [picked, onPicked]);
  const limit = formatRupees(payment.codLimitPaise);
  const total = formatRupees(payablePaise);

  if (!online && !codOk) {
    return (
      <div className="cstep-body enter" data-body>
        <p className="note note--bad">
          <Icon name="alert" size={22} />
          <span>{C.codOnlyOver(limit, total)}</span>
        </p>
      </div>
    );
  }

  return (
    <div className="cstep-body enter" data-body>
      <fieldset className="opts">
        <legend className="sr-only">{C.legend}</legend>
        {online ? (
          <label className="opt">
            <input
              className="opt-input"
              type="radio"
              name="pay"
              value="online"
              checked={picked === "prepaid"}
              onChange={() => setPicked("prepaid")}
            />
            <span className="opt-radio" aria-hidden="true" />
            <span className="opt-body">
              <span className="opt-title">
                <CardIcon />
                {C.online}
              </span>
              {payment.prepaidTotals ? (
                <span className="opt-text">
                  <b>{C.onlineOffer(formatRupees(payment.prepaidTotals.payablePaise))}</b>
                </span>
              ) : null}
              <span className="opt-text">{C.onlineText}</span>
              <span className="opt-why">
                <Icon name="shield" />
                <span>{C.onlineWhy}</span>
              </span>
            </span>
          </label>
        ) : null}
        <label className="opt">
          <input
            className="opt-input"
            type="radio"
            name="pay"
            value="cod"
            checked={picked === "cod"}
            disabled={!codOk}
            aria-describedby={codOk ? undefined : "cod-why"}
            onChange={() => setPicked("cod")}
          />
          <span className="opt-radio" aria-hidden="true" />
          <span className="opt-body">
            <span className="opt-title">
              <Icon name="cash" />
              {C.cod}
            </span>
            {online && codOk ? (
              <span className="opt-text">
                <b>{C.youPay(total)}</b>
              </span>
            ) : null}
            <span className="opt-text">{C.codText(limit)}</span>
            {codOk ? null : (
              <span className="opt-why" id="cod-why">
                <Icon name="alert" />
                <span>
                  {C.codOverStart}
                  <b className="mono">{total}</b>
                  {C.codOverEnd(limit)}
                </span>
              </span>
            )}
          </span>
        </label>
      </fieldset>
      {picked ? (
        <div className="cstep-actions">
          <Button variant="forest" size="lg" onClick={() => onChosen(picked)}>
            {C.continue}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
