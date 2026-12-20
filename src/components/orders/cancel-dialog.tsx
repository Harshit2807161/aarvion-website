"use client";

/**
 * "Cancel this order?" (prototype `#cancel-dialog`): the five reasons in prototype order, a note
 * for "Something else", "Cancel order" and "Keep order", in the storefront's `Overlay` (a centred
 * dialog; a bottom sheet below 640px). No reason, no request: "Choose a reason to cancel." The note
 * (at most 500 characters) is sent and never logged. A refusal stays in the dialog: `not_cancellable`
 * (the order was packed meanwhile) says so and asks the page to re-read the order; on an unpaid
 * order whose payment checks are blocked, `payment_check_unavailable` says the payment is being
 * checked (nothing changed) and `payment_received` says it came through (the page re-reads the
 * now placed order). A cancel that
 * worked closes the dialog and hands the new order to the page, which focuses its headline and
 * announces. Dismissing it (Keep order, Escape, the close button) returns focus to `returnFocusTo`:
 * the page passes its Cancel order button, or the headline once that button is gone. An answer that
 * arrives after the dialog left (the session ended, another shopper, a back/forward-cache restore)
 * is dropped: it must not hand a delivery address or patient name back to the page.
 */
import { type RefObject, useEffect, useRef, useState } from "react";
import { Button } from "@/components/base/button.client";
import { Icon } from "@/components/base/icon";
import { Overlay } from "@/components/overlay/overlay";
import { formatRupees } from "@/lib/format/rupees";
import { CANCEL_NOTE_MAX, CANCEL_REASONS, type CancelReason } from "@/server/orders/rules";
import type { OrderView } from "@/server/orders/view";
import { CANCEL_REASON_LABELS, ORDER_COPY } from "./order-copy";
import { cancelOrder } from "./orders-api";

const C = ORDER_COPY.cancel;

/** What the lead sentence says about the money, for this order. */
function money(order: OrderView): string {
  if (order.payment.method === "cod") return C.nothingCharged;
  const amount = formatRupees(order.totals.payablePaise);
  // A paid order on hold is `refund_pending`: the money was taken and goes back when it is cancelled.
  return order.payment.status === "pending" ? C.maybePaid : C.refund(amount);
}

export function CancelDialog({
  order,
  open,
  onOpenChange,
  returnFocusTo,
  onCancelled,
  onRefused,
}: {
  order: OrderView;
  open: boolean;
  onOpenChange(open: boolean): void;
  returnFocusTo: RefObject<HTMLElement | null>;
  onCancelled(order: OrderView): void;
  /** The server says the order can no longer be cancelled: the page re-reads it. */
  onRefused(): void;
}) {
  const [reason, setReason] = useState<CancelReason | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function close(next: boolean) {
    if (busy) return;
    if (!next) {
      setReason(null);
      setNote("");
      setError(null);
    }
    onOpenChange(next);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!reason) {
      setError(C.chooseReason);
      return;
    }
    setError(null);
    setBusy(true);
    const text = reason === "other" ? note.trim() : "";
    const r = await cancelOrder(order.number, { reason, ...(text ? { note: text } : {}) });
    if (!alive.current) return;
    setBusy(false);
    if (r.ok) {
      setReason(null);
      setNote("");
      onOpenChange(false);
      onCancelled(r.order);
      return;
    }
    if (r.error === "not_cancellable") {
      setError(C.notCancellable);
      onRefused();
      return;
    }
    // The order is unpaid and its payment checks are blocked: the server asked Razorpay first.
    if (r.error === "payment_check_unavailable") {
      setError(C.checkingPayment);
      return;
    }
    if (r.error === "payment_received") {
      setError(C.paymentReceived);
      onRefused();
      return;
    }
    setError(C.failed);
  }

  return (
    <Overlay
      open={open}
      onOpenChange={close}
      variant="dialog"
      title={C.title}
      closeLabel={C.keepClose}
      returnFocusTo={returnFocusTo}
    >
      <form className="form" onSubmit={submit} noValidate>
        <p className="muted" id="cx-desc">
          {C.lead}
          {money(order)}
        </p>
        <fieldset className="reasons field" aria-describedby={error ? "cx-err" : undefined}>
          <legend className="label">{C.why}</legend>
          {CANCEL_REASONS.map((value, i) => (
            <label className="opt" key={value}>
              <input
                className="opt-input"
                type="radio"
                name="cx"
                value={value}
                checked={reason === value}
                onChange={() => {
                  setReason(value);
                  setError(null);
                }}
                id={i === 0 ? "cx-1" : undefined}
              />
              <span className="opt-radio" aria-hidden="true" />
              <span className="opt-body">
                <span className="opt-title">{CANCEL_REASON_LABELS[value]}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {reason === "other" ? (
          <div className="field">
            <label className="label" htmlFor="cx-note">
              {C.more} <span className="opt-hint">{C.optional}</span>
            </label>
            <textarea
              className="field-box textarea"
              id="cx-note"
              name="note"
              rows={3}
              maxLength={CANCEL_NOTE_MAX}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
        ) : null}
        {error ? (
          <p className="note note--bad" id="cx-err" role="alert">
            <Icon name="alert" size={22} />
            <span>{error}</span>
          </p>
        ) : null}
        <div className="cstep-actions">
          <Button type="submit" variant="danger" busy={busy && C.submitting}>
            {C.submit}
          </Button>
          <Button type="button" variant="quiet" onClick={() => close(false)}>
            {C.keep}
          </Button>
        </div>
      </form>
    </Overlay>
  );
}
