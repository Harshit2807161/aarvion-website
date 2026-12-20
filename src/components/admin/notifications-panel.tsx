"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { StaffNotificationRow } from "@/server/notifications/staff";
import { TableScroll } from "./table-scroll";
import { adminFetch } from "./admin-api";
import { readFailureText, type ReadFailure } from "./read-failure";
import { ADMIN_COPY } from "./admin-copy";
import { hasCap, useStaff } from "./admin-shell";
import { formatWhen } from "./format";

const COPY = ADMIN_COPY.messages;
const STATUS_CHIP = {
  pending: "warn",
  sending: "warn",
  sent: "ok",
  skipped: "neutral",
  dead: "danger",
} as const;

/** `smsOffered` (false while SMS is off; the page reads it): an SMS row then offers no Resend. */
type Props = ({ kind: "dead" } | { kind: "order"; number: string }) & { smsOffered?: boolean };
type Said = { tone: "status" | "alert"; text: string };

/**
 * Customer messages for staff (Task D13's routes). `kind: "dead"` lists every failed message
 * (the dead-notifications section); `kind: "order"` lists one order's messages of every status
 * (the order's Messages panel). A row that may be resent has a "Resend" button for a role with
 * `notify.act`; one whose outcome is unknown (the provider may have delivered it) needs the
 * box ticked first, a record that staff checked the customer did not get it (ruling R7). The
 * server judges everything else (age, the three-resend cap) and the row says when it cannot.
 * The destination is masked by the server; nothing else about the customer is in a row.
 */
const RESEND_CODES = [
  "not_dead",
  "sms_off",
  "stale",
  "already_resent",
  "resend_limit",
  "confirm_required",
  "not_found",
  "resend_unconfirmed",
  "rate_limited",
] as const;

/**
 * A refused resend in words, like the order actions' (`order-action-form.tsx`): a known code has
 * its own sentence, then by status (403 access, 429 the shared limit, 5xx the server), and only
 * a transport failure (status 0) blames the connection; any other refusal names its code.
 */
function resendFailure(status: number, error: string): string {
  const F = COPY.resendFailed;
  if (status === 0) return F.network;
  const known = (RESEND_CODES as readonly string[]).includes(error);
  if (known) return F[error as (typeof RESEND_CODES)[number]];
  if (status === 403) return F.forbidden;
  if (status === 429) return F.rate_limited;
  if (status >= 500) return F.server;
  return F.refused(/^[a-z_]{1,40}$/.test(error) ? error : String(status));
}

export function NotificationsPanel(props: Props) {
  const me = useStaff();
  if (!hasCap(me, "orders.read")) return <p className="empty">{COPY.noAccess}</p>;
  return <Panel {...props} canAct={hasCap(me, "notify.act")} />;
}

function Panel(props: Props & { canAct: boolean }) {
  const dead = props.kind === "dead";
  const path = dead
    ? "/api/admin/notifications?status=dead"
    : `/api/admin/orders/${encodeURIComponent(props.number)}/notifications`;
  const [rows, setRows] = useState<StaffNotificationRow[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [failed, setFailed] = useState<ReadFailure | null>(null);
  const [busy, setBusy] = useState(false); // a refresh or "Load more"
  const [sending, setSending] = useState<string | null>(null); // the id being resent
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [said, setSaid] = useState<Said | null>(null);
  const turn = useRef(0);

  const load = useCallback(
    (after?: string) => {
      const mine = ++turn.current;
      const url = after ? `${path}${path.includes("?") ? "&" : "?"}after=${after}` : path;
      void adminFetch<{ rows: StaffNotificationRow[]; next?: string | null }>(url).then((res) => {
        if (mine !== turn.current) return;
        setBusy(false);
        setFailed(res.ok ? null : res);
        if (!res.ok) return;
        setRows((prev) => {
          const seen = new Set(after ? (prev ?? []).map((r) => r.id) : []);
          return [...(after ? (prev ?? []) : []), ...res.data.rows.filter((r) => !seen.has(r.id))];
        });
        setNext(res.data.next ?? null);
      });
    },
    [path],
  );
  useEffect(() => load(), [load]);

  const resend = async (row: StaffNotificationRow) => {
    if (sending !== null) return; // one resend at a time
    setSending(row.id);
    setSaid(null);
    const res = await adminFetch<{ newId: string }>(`/api/admin/notifications/${row.id}/resend`, {
      method: "POST",
      body: { confirmUnknownSms: ticked.has(row.id) },
    });
    setSending(null);
    if (res.ok) {
      setSaid({ tone: "status", text: COPY.resendDone });
    } else {
      setSaid({ tone: "alert", text: resendFailure(res.status, res.error) });
    }
    setBusy(true);
    load(); // the row's state changed, or was already different: show the truth
  };

  const toggle = (id: string, on: boolean) =>
    setTicked((prev) => {
      const s = new Set(prev);
      if (on) s.add(id);
      else s.delete(id);
      return s;
    });

  const cols = props.canAct ? 7 : 6;
  return (
    <section className="panel" aria-labelledby={`h-msg-${dead ? "dead" : "order"}`}>
      <div className="panel-head">
        <h2 id={`h-msg-${dead ? "dead" : "order"}`}>{dead ? COPY.deadTitle : COPY.orderTitle}</h2>
        <button
          type="button"
          className="btn sm"
          onClick={() => {
            setSaid(null);
            setBusy(true);
            load();
          }}
          disabled={busy}
        >
          {COPY.refresh}
        </button>
      </div>
      {said?.tone === "status" && (
        <p className="msg-said" role="status">
          {said.text}
        </p>
      )}
      {said?.tone === "alert" && (
        <div className="signout-error" role="alert">
          <span>{said.text}</span>
        </div>
      )}
      {failed && (
        <div className="signout-error" role="alert">
          <span>{readFailureText(ADMIN_COPY.readFailure.subjects.messages, failed)}</span>
        </div>
      )}
      <TableScroll
        className="tbl-wrap flush"
        tabIndex={0}
        role="region"
        aria-label={COPY.tableLabel}
      >
        <table className="tbl" style={{ minWidth: "54rem" }}>
          <thead>
            <tr>
              {dead ? (
                <th scope="col">{COPY.cols.order}</th>
              ) : (
                <th scope="col">{COPY.cols.status}</th>
              )}
              <th scope="col">{COPY.cols.message}</th>
              <th scope="col">{COPY.cols.channel}</th>
              <th scope="col">{COPY.cols.problem}</th>
              <th scope="col">{COPY.cols.to}</th>
              <th scope="col">{COPY.cols.when}</th>
              {props.canAct && <th scope="col">{COPY.cols.action}</th>}
            </tr>
          </thead>
          <tbody aria-busy={busy}>
            {rows?.map((r) => (
              <tr key={r.id}>
                <td>
                  {dead ? (
                    <span className="id">{r.orderNumber ?? "–"}</span>
                  ) : (
                    <span className={`chip ${STATUS_CHIP[r.status] ?? "neutral"}`}>
                      {COPY.status[r.status] ?? r.status}
                    </span>
                  )}
                </td>
                <td>{COPY.types[r.type] ?? r.type}</td>
                <td>{COPY.channels[r.channel] ?? r.channel}</td>
                <td>{r.lastError ? (COPY.errors[r.lastError] ?? r.lastError) : "–"}</td>
                <td className="mono">{r.toMasked ?? COPY.noDestination}</td>
                <td className="num">{formatWhen(r.createdAt)}</td>
                {props.canAct && (
                  <td>
                    <ResendCell
                      row={r}
                      smsOff={r.channel === "sms" && props.smsOffered === false}
                      busy={sending === r.id}
                      locked={sending !== null}
                      ticked={ticked.has(r.id)}
                      onTick={(on) => toggle(r.id, on)}
                      onResend={() => void resend(r)}
                    />
                  </td>
                )}
              </tr>
            ))}
            {rows?.length === 0 && (
              <tr>
                <td colSpan={cols} className="empty">
                  <strong>{dead ? COPY.empty : COPY.emptyOrder}</strong>
                </td>
              </tr>
            )}
            {rows === null && !failed && (
              <tr>
                <td colSpan={cols} className="empty">
                  {COPY.loading}
                </td>
              </tr>
            )}
          </tbody>
        </table>
        <div className="tbl-foot">
          <span>{rows ? COPY.count(rows.length) : ""}</span>
          {next && (
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                setBusy(true);
                load(next);
              }}
              disabled={busy}
            >
              {COPY.more}
            </button>
          )}
        </div>
      </TableScroll>
    </section>
  );
}

function ResendCell({
  row,
  smsOff,
  busy,
  locked,
  ticked,
  onTick,
  onResend,
}: {
  row: StaffNotificationRow;
  /** An SMS while SMS is off: never resent (the server answers 409 `sms_off`). */
  smsOff: boolean;
  busy: boolean;
  /** Another row's resend is in flight: one at a time. */
  locked: boolean;
  ticked: boolean;
  onTick: (on: boolean) => void;
  onResend: () => void;
}) {
  if (row.resentAs) return <span className="muted">{COPY.resent}</span>;
  if (row.status !== "dead") return <span className="muted">–</span>;
  if (smsOff)
    return (
      <span className="muted" title={COPY.cannotSmsOffHint}>
        {COPY.cannotSmsOff}
      </span>
    );
  if (!row.canResend)
    return (
      <span className="muted" title={COPY.cannotHint}>
        {COPY.cannot}
      </span>
    );
  const blocked = row.confirmRequired && !ticked;
  return (
    <div className="resend">
      {row.confirmRequired && (
        <label className="check-row">
          <input type="checkbox" checked={ticked} onChange={(e) => onTick(e.target.checked)} />
          <span>{COPY.confirm}</span>
        </label>
      )}
      <button
        type="button"
        className="btn sm"
        onClick={onResend}
        disabled={blocked || busy || locked}
      >
        {busy ? COPY.resending : COPY.resend}
        <span className="sr-only">
          {" "}
          {COPY.types[row.type]}, {COPY.channels[row.channel]}
          {row.orderNumber ? `, ${row.orderNumber}` : ""}
        </span>
      </button>
    </div>
  );
}
