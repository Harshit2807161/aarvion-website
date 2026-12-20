"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { formatRupees } from "@/lib/format/rupees";
import { plainText } from "@/lib/plain-text";
import type { StaffOrderView } from "@/server/admin/orders";
import type { RefundOutcome } from "@/server/orders/refunds";
import {
  ShipInput,
  STAFF_CANCEL_REASONS,
  staffCancelReasonsFor,
  type StaffAction,
} from "@/server/admin/rules";
import { adminFetch } from "./admin-api";
import { ADMIN_COPY } from "./admin-copy";

const COPY = ADMIN_COPY.orders;

/** What an action left behind for the page to show; `reload` asks it to read the order again. */
export type ActionResult = { kind: "ok" | "error"; text: string; reload: boolean };

/** The refund outcome of a cancel in words (null when no refund is involved). */
export function refundWords(outcome: RefundOutcome | null): string | null {
  switch (outcome) {
    case "requested":
      return COPY.refundWords.requested;
    case "processed":
      return COPY.refundWords.processed;
    case "failed":
    case "busy":
    case "refund_unconfirmed":
      return COPY.refundWords.retry;
    case "blocked":
      return COPY.refundWords.blocked;
    default:
      return null;
  }
}

/**
 * The answer to a refused action, in the server's own words for its code: every code with a
 * message gets it (a refusal is never "check your connection"); a 409 also reloads the order. An
 * unknown code falls back by status, and only a transport failure (status 0) blames the network.
 */
function failure(status: number, error: string): ActionResult {
  const known = COPY.errors as unknown as Record<string, string | undefined>;
  const reload = status === 409;
  // A transport failure is the only case that blames the connection.
  if (status === 0) return { kind: "error", text: known.network!, reload };
  if (Object.hasOwn(known, error) && typeof known[error] === "string") {
    return { kind: "error", text: known[error]!, reload };
  }
  const byStatus: Record<number, string> = {
    400: known.invalid_request!,
    403: known.forbidden!,
    404: known.not_found!,
    409: known.conflict!,
    413: known.invalid_request!,
    429: known.rate_limited!,
  };
  // An unknown 4xx is still a refusal: name its code (only when it looks like one).
  const code = /^[a-z_]{1,40}$/.test(error) ? error : "unknown";
  const text = byStatus[status] ?? (status >= 500 ? known.server! : COPY.errors.refused(code));
  return { kind: "error", text, reload };
}

type Open = "ship" | "deliver" | "cancel" | "return_to_sender" | null;
type ShipErrors = { courier?: string; awb?: string; tracking?: string };

/**
 * The actions of an order as buttons: exactly the ones `order.actions` lists, in that order (the
 * server decides what is allowed; this only mirrors it). Ship, delivering a COD order and cancel
 * open a small form first, and so does "Returned to sender": a cancel after packing (D24 I2)
 * names on its button what happens to the money (a refund of the total, or no cash to collect).
 * A packed order's cancel has one reason, out of stock, so it shows no reason list. Every request carries `expectedRev` (the order as this screen read it)
 * and one is in flight at a time, so a double click sends once. Client checks of the ship fields
 * use the server's own `ShipInput`; the server stays the authority and normalises the AWB, which
 * is sent as typed.
 */
export function OrderActionForm({
  order,
  onResult,
  smsOffered = true,
}: {
  order: StaffOrderView;
  onResult: (r: ActionResult) => void;
  smsOffered?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState<Open>(null);
  const [busy, setBusy] = useState(false);
  const inflight = useRef(false);
  const [courier, setCourier] = useState("");
  const [awb, setAwb] = useState("");
  const [tracking, setTracking] = useState("");
  const [shipErrors, setShipErrors] = useState<ShipErrors>({});
  const [cash, setCash] = useState<"yes" | "no" | null>(null);
  const [cashError, setCashError] = useState(false);
  const [reason, setReason] = useState<(typeof STAFF_CANCEL_REASONS)[number] | "">("");
  const [cancelErrors, setCancelErrors] = useState<{ reason?: string; note?: string }>({});
  const [note, setNote] = useState("");
  // A packed order is cancelled only as out of stock (`staffCancelReasonsFor`).
  const reasons = staffCancelReasonsFor(order.status);
  const onlyReason = reasons.length === 1 ? reasons[0]! : null;
  const refunds =
    order.method === "prepaid" &&
    (order.payment.status === "paid" || order.payment.status === "refund_pending");
  const amount = formatRupees(order.payablePaise);

  async function send(action: StaffAction, fields: Record<string, unknown> = {}) {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(true);
    const res = await adminFetch<{ refund: RefundOutcome | null }>(
      `/api/admin/orders/${encodeURIComponent(order.number)}/actions`,
      { method: "POST", body: { action, ...fields, expectedRev: order.rev } },
    );
    inflight.current = false;
    setBusy(false);
    if (!res.ok) {
      // A refused note is the note field's problem, not a reason to reload the order.
      if (
        action === "cancel" &&
        note.trim() !== "" &&
        res.status === 400 &&
        res.error === "invalid_request"
      ) {
        setCancelErrors({ note: COPY.cancelForm.noteRefused });
        return;
      }
      onResult(failure(res.status, res.error));
      return;
    }
    const refund =
      action === "cancel" || action === "return_to_sender" ? refundWords(res.data.refund) : null;
    onResult({
      kind: "ok",
      text: refund ? `${COPY.done[action]} ${refund}.` : COPY.done[action],
      reload: true,
    });
    setOpen(null);
  }

  function submitShip(e: FormEvent) {
    e.preventDefault();
    const typed = { courier, awb, ...(tracking.trim() && { trackingUrl: tracking.trim() }) };
    const parsed = ShipInput.safeParse(typed);
    if (!parsed.success) {
      const errors: ShipErrors = {};
      for (const issue of parsed.error.issues) {
        const field = issue.path[0];
        if (field === "courier") errors.courier = COPY.shipForm.courierBad;
        else if (field === "awb")
          errors.awb = awb.trim() === "" ? COPY.shipForm.awbMissing : COPY.shipForm.awbBad;
        else if (field === "trackingUrl") errors.tracking = COPY.shipForm.trackingBad;
      }
      setShipErrors(errors);
      return;
    }
    setShipErrors({});
    void send("ship", typed);
  }

  function submitDeliver(e: FormEvent) {
    e.preventDefault();
    if (cash === null) {
      setCashError(true);
      return;
    }
    setCashError(false);
    void send("deliver", { cashCollected: cash === "yes" });
  }

  function submitCancel(e: FormEvent) {
    e.preventDefault();
    const errors: { reason?: string; note?: string } = {};
    const chosen = onlyReason ?? reason;
    if (chosen === "") errors.reason = COPY.cancelForm.reasonMissing;
    // The very validator the route parses the note with, so the two cannot disagree.
    if (!plainText(0, 500).safeParse(note).success) errors.note = COPY.cancelForm.noteBad;
    setCancelErrors(errors);
    if (chosen === "" || errors.note) return;
    void send("cancel", { reason: chosen, ...(note.trim() && { note: note.trim() }) });
  }

  const click = (a: StaffAction) => {
    switch (a) {
      case "ship":
      case "cancel":
      case "return_to_sender":
        setOpen(open === a ? null : a);
        return;
      case "deliver":
        if (order.method === "cod") setOpen(open === "deliver" ? null : "deliver");
        else void send("deliver", { cashCollected: false });
        return;
      case "hold":
        void send("hold", { reason: "rx_query" });
        return;
      default:
        void send(a);
    }
  };

  const listId = `${id}-couriers`;
  return (
    <>
      <div className="action-row">
        {order.actions.map((a) => (
          <button
            key={a}
            type="button"
            className={`btn${
              a === "cancel" || a === "return_to_sender"
                ? " danger"
                : a === "hold"
                  ? ""
                  : " primary"
            }`}
            aria-expanded={
              a === "ship" ||
              a === "cancel" ||
              a === "return_to_sender" ||
              (a === "deliver" && order.method === "cod")
                ? open === a
                : undefined
            }
            disabled={busy}
            title={a === "hold" ? COPY.act.holdTitle : undefined}
            onClick={() => click(a)}
          >
            {COPY.act[a]}
          </button>
        ))}
      </div>

      {open === "ship" && (
        <form className="inline-form" onSubmit={submitShip} noValidate>
          <fieldset className="bare" disabled={busy}>
            <div className="form-grid">
              <div className={`field${shipErrors.courier ? " invalid" : ""}`}>
                <label htmlFor={`${id}-courier`}>{COPY.shipForm.courier}</label>
                <input
                  id={`${id}-courier`}
                  className="input"
                  list={listId}
                  autoComplete="off"
                  value={courier}
                  aria-invalid={!!shipErrors.courier || undefined}
                  aria-describedby={`${id}-courier-e`}
                  onChange={(e) => setCourier(e.target.value)}
                />
                <datalist id={listId}>
                  {COPY.shipForm.couriers.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
                <span
                  className="err"
                  id={`${id}-courier-e`}
                  role={shipErrors.courier ? "alert" : undefined}
                >
                  {shipErrors.courier}
                </span>
              </div>
              <div className={`field${shipErrors.awb ? " invalid" : ""}`}>
                <label htmlFor={`${id}-awb`}>{COPY.shipForm.awb}</label>
                <input
                  id={`${id}-awb`}
                  className="input"
                  autoComplete="off"
                  value={awb}
                  aria-invalid={!!shipErrors.awb || undefined}
                  aria-describedby={`${id}-awb-e`}
                  onChange={(e) => setAwb(e.target.value)}
                />
                <span
                  className="err"
                  id={`${id}-awb-e`}
                  role={shipErrors.awb ? "alert" : undefined}
                >
                  {shipErrors.awb}
                </span>
              </div>
              <div className={`field full${shipErrors.tracking ? " invalid" : ""}`}>
                <label htmlFor={`${id}-url`}>{COPY.shipForm.tracking}</label>
                <input
                  id={`${id}-url`}
                  className="input"
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  placeholder="https://"
                  value={tracking}
                  aria-invalid={!!shipErrors.tracking || undefined}
                  aria-describedby={`${id}-url-h ${id}-url-e`}
                  onChange={(e) => setTracking(e.target.value)}
                />
                <span className="hint" id={`${id}-url-h`}>
                  {smsOffered ? COPY.shipForm.trackingHint : COPY.shipForm.trackingHintEmail}
                </span>
                <span
                  className="err"
                  id={`${id}-url-e`}
                  role={shipErrors.tracking ? "alert" : undefined}
                >
                  {shipErrors.tracking}
                </span>
              </div>
            </div>
            <div className="action-row">
              <button className="btn primary" type="submit">
                {COPY.shipForm.submit}
              </button>
              <button className="btn ghost" type="button" onClick={() => setOpen(null)}>
                {COPY.shipForm.back}
              </button>
            </div>
          </fieldset>
        </form>
      )}

      {open === "deliver" && (
        <form className="inline-form" onSubmit={submitDeliver} noValidate>
          <fieldset className={`bare${cashError ? " invalid" : ""}`} disabled={busy}>
            <legend>{COPY.deliverForm.legend}</legend>
            <label className="check-row">
              <input
                type="radio"
                name={`${id}-cash`}
                checked={cash === "yes"}
                onChange={() => setCash("yes")}
              />
              <span>{COPY.deliverForm.yes}</span>
            </label>
            <label className="check-row">
              <input
                type="radio"
                name={`${id}-cash`}
                checked={cash === "no"}
                onChange={() => setCash("no")}
              />
              <span>{COPY.deliverForm.no}</span>
            </label>
            {cashError && (
              <span className="err" role="alert">
                {COPY.deliverForm.choose}
              </span>
            )}
            <div className="action-row">
              <button className="btn primary" type="submit">
                {COPY.deliverForm.submit}
              </button>
              <button className="btn ghost" type="button" onClick={() => setOpen(null)}>
                {COPY.deliverForm.back}
              </button>
            </div>
          </fieldset>
        </form>
      )}

      {open === "cancel" && (
        <form className="inline-form" onSubmit={submitCancel} noValidate>
          <fieldset className="bare" disabled={busy}>
            {onlyReason && <p className="why">{COPY.lateCancel.packedLead}</p>}
            <div className="form-grid">
              {!onlyReason && (
                <div className={`field full${cancelErrors.reason ? " invalid" : ""}`}>
                  <label htmlFor={`${id}-reason`}>{COPY.cancelForm.reason}</label>
                  <select
                    id={`${id}-reason`}
                    className="select"
                    value={reason}
                    aria-invalid={!!cancelErrors.reason || undefined}
                    aria-describedby={`${id}-reason-e`}
                    onChange={(e) => setReason(e.target.value as typeof reason)}
                  >
                    <option value="">{COPY.cancelForm.reasonPlaceholder}</option>
                    {STAFF_CANCEL_REASONS.map((r) => (
                      <option key={r} value={r}>
                        {COPY.cancelForm.reasons[r]}
                      </option>
                    ))}
                  </select>
                  <span
                    className="err"
                    id={`${id}-reason-e`}
                    role={cancelErrors.reason ? "alert" : undefined}
                  >
                    {cancelErrors.reason}
                  </span>
                </div>
              )}
              <div className={`field full${cancelErrors.note ? " invalid" : ""}`}>
                <label htmlFor={`${id}-note`}>{COPY.cancelForm.note}</label>
                <input
                  id={`${id}-note`}
                  className="input"
                  type="text"
                  maxLength={500}
                  autoComplete="off"
                  value={note}
                  aria-invalid={!!cancelErrors.note || undefined}
                  aria-describedby={`${id}-note-e`}
                  onChange={(e) => setNote(e.target.value)}
                />
                <span
                  className="err"
                  id={`${id}-note-e`}
                  role={cancelErrors.note ? "alert" : undefined}
                >
                  {cancelErrors.note}
                </span>
              </div>
            </div>
            <div className="action-row">
              <button className="btn danger solid" type="submit">
                {onlyReason && refunds
                  ? COPY.lateCancel.cancelAndRefund(amount)
                  : COPY.cancelForm.submit}
              </button>
              <button className="btn ghost" type="button" onClick={() => setOpen(null)}>
                {COPY.cancelForm.back}
              </button>
            </div>
          </fieldset>
        </form>
      )}

      {open === "return_to_sender" && (
        <div className="inline-form">
          <fieldset className="bare" disabled={busy}>
            <p className="why">{COPY.lateCancel.rtoAsk}</p>
            <div className="action-row">
              <button
                className="btn danger solid"
                type="button"
                onClick={() => void send("return_to_sender")}
              >
                {order.method === "cod"
                  ? COPY.lateCancel.rtoNoCash
                  : COPY.lateCancel.rtoRefund(amount)}
              </button>
              <button className="btn ghost" type="button" onClick={() => setOpen(null)}>
                {COPY.lateCancel.back}
              </button>
            </div>
          </fieldset>
        </div>
      )}
    </>
  );
}
