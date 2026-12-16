"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import type { StaffOrderView } from "@/server/admin/orders";
import { ShipInput, STAFF_CANCEL_REASONS, type StaffAction } from "@/server/admin/rules";
import { adminFetch } from "./admin-api";
import { ADMIN_COPY } from "./admin-copy";

const COPY = ADMIN_COPY.orders;

/** What an action left behind for the page to show; `reload` asks it to read the order again. */
export type ActionResult = { kind: "ok" | "error"; text: string; reload: boolean };

type Outcome =
  "requested" | "processed" | "not_due" | "busy" | "failed" | "blocked" | "refund_unconfirmed";

/** The refund outcome of a cancel in words (null when no refund is involved). */
function refundWords(outcome: Outcome | null): string | null {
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

/** The answer to a refused action: 409s are the server's own codes, the rest by status. */
function failure(status: number, error: string): ActionResult {
  const known = COPY.errors as Record<string, string>;
  if (status === 409) {
    return { kind: "error", text: known[error] ?? known.stale!, reload: true };
  }
  if (status === 403) return { kind: "error", text: COPY.errors.forbidden, reload: false };
  if (status === 429) return { kind: "error", text: COPY.errors.rate_limited, reload: false };
  return { kind: "error", text: COPY.errors.network, reload: false };
}

type Open = "ship" | "deliver" | "cancel" | null;
type ShipErrors = { courier?: string; awb?: string; tracking?: string };

/**
 * The actions of an order as buttons: exactly the ones `order.actions` lists, in that order (the
 * server decides what is allowed; this only mirrors it). Ship, delivering a COD order and cancel
 * open a small form first. Every request carries `expectedRev` (the order as this screen read it)
 * and one is in flight at a time, so a double click sends once. Client checks of the ship fields
 * use the server's own `ShipInput`; the server stays the authority and normalises the AWB, which
 * is sent as typed.
 */
export function OrderActionForm({
  order,
  onResult,
}: {
  order: StaffOrderView;
  onResult: (r: ActionResult) => void;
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
  const [reason, setReason] = useState<(typeof STAFF_CANCEL_REASONS)[number]>("customer_request");
  const [note, setNote] = useState("");

  async function send(action: StaffAction, fields: Record<string, unknown> = {}) {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(true);
    const res = await adminFetch<{ refund: Outcome | null }>(
      `/api/admin/orders/${encodeURIComponent(order.number)}/actions`,
      { method: "POST", body: { action, ...fields, expectedRev: order.rev } },
    );
    inflight.current = false;
    setBusy(false);
    if (!res.ok) {
      onResult(failure(res.status, res.error));
      return;
    }
    const refund = action === "cancel" ? refundWords(res.data.refund) : null;
    onResult({
      kind: "ok",
      text: refund ? `${COPY.done.cancel} ${refund}.` : COPY.done[action],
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
    void send("cancel", { reason, ...(note.trim() && { note: note.trim() }) });
  }

  const click = (a: StaffAction) => {
    switch (a) {
      case "ship":
      case "cancel":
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
            className={`btn${a === "cancel" ? " danger" : a === "hold" ? "" : " primary"}`}
            aria-expanded={
              a === "ship" || a === "cancel" || (a === "deliver" && order.method === "cod")
                ? open === a
                : undefined
            }
            disabled={busy}
            onClick={() => click(a)}
          >
            {COPY.act[a]}
          </button>
        ))}
      </div>
      {order.actions.includes("hold") && <p className="why">{COPY.act.holdReason}</p>}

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
                  {COPY.shipForm.trackingHint}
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
              <span className="err" role="alert" style={{ display: "block" }}>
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
            <div className="form-grid">
              <div className="field full">
                <label htmlFor={`${id}-reason`}>{COPY.cancelForm.reason}</label>
                <select
                  id={`${id}-reason`}
                  className="select"
                  value={reason}
                  onChange={(e) => setReason(e.target.value as typeof reason)}
                >
                  {STAFF_CANCEL_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {COPY.cancelForm.reasons[r]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field full">
                <label htmlFor={`${id}-note`}>{COPY.cancelForm.note}</label>
                <textarea
                  id={`${id}-note`}
                  className="input"
                  maxLength={500}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>
            </div>
            <div className="action-row">
              <button className="btn danger solid" type="submit">
                {COPY.cancelForm.submit}
              </button>
              <button className="btn ghost" type="button" onClick={() => setOpen(null)}>
                {COPY.cancelForm.back}
              </button>
            </div>
          </fieldset>
        </form>
      )}
    </>
  );
}
