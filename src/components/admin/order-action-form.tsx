"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import type { StaffOrderView } from "@/server/admin/orders";
import { ShipInput, type StaffAction } from "@/server/admin/rules";
import { adminFetch } from "./admin-api";
import { ADMIN_COPY } from "./admin-copy";

const COPY = ADMIN_COPY.orders;

/** What an action left behind for the page to show; `reload` asks it to read the order again. */
export type ActionResult = { kind: "ok" | "error"; text: string; reload: boolean };

/**
 * The answer to a refused action, in the server's own words for its code: every code with a
 * message gets it (a refusal is never "check your connection"); a 409 also reloads the order. An
 * unknown code falls back by status, and only a transport failure (status 0) blames the network.
 */
function failure(status: number, error: string): ActionResult {
  const known = COPY.errors as Record<string, string>;
  const byStatus =
    status === 409
      ? known.stale
      : status === 403
        ? known.forbidden
        : status === 429
          ? known.rate_limited
          : status === 404
            ? known.not_found
            : status === 400 || status === 413
              ? known.invalid_request
              : status >= 500
                ? known.server
                : known.network;
  const text = status === 0 ? known.network : (known[error] ?? byStatus);
  return { kind: "error", text: text!, reload: status === 409 };
}

type Open = "ship" | "deliver" | null;
type ShipErrors = { courier?: string; awb?: string; tracking?: string };

/**
 * The actions of an order as buttons: exactly the ones `order.actions` lists, in that order (the
 * server decides what is allowed; this only mirrors it). Ship and delivering a COD order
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
  async function send(
    action: Exclude<StaffAction, "cancel">,
    fields: Record<string, unknown> = {},
  ) {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(true);
    const res = await adminFetch<unknown>(
      `/api/admin/orders/${encodeURIComponent(order.number)}/actions`,
      { method: "POST", body: { action, ...fields, expectedRev: order.rev } },
    );
    inflight.current = false;
    setBusy(false);
    if (!res.ok) {
      onResult(failure(res.status, res.error));
      return;
    }
    onResult({
      kind: "ok",
      text: COPY.done[action],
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

  const click = (a: Exclude<StaffAction, "cancel">) => {
    switch (a) {
      case "ship":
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

  // Cancel has its own form (the next change); until then its button is not offered.
  const offered = order.actions.filter((a): a is Exclude<StaffAction, "cancel"> => a !== "cancel");
  const listId = `${id}-couriers`;
  return (
    <>
      <div className="action-row">
        {offered.map((a) => (
          <button
            key={a}
            type="button"
            className={`btn${a === "hold" ? "" : " primary"}`}
            aria-expanded={
              a === "ship" || (a === "deliver" && order.method === "cod") ? open === a : undefined
            }
            disabled={busy}
            onClick={() => click(a)}
          >
            {COPY.act[a]}
          </button>
        ))}
      </div>
      {offered.includes("hold") && <p className="why">{COPY.act.holdReason}</p>}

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
    </>
  );
}
