"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { StaffEnquiryRow } from "@/server/admin/enquiries";
import { adminFetch, type AdminResult } from "./admin-api";
import { ADMIN_COPY } from "./admin-copy";
import { hasCap, useStaff } from "./admin-shell";
import { formatWhen } from "./rx-queue";

const COPY = ADMIN_COPY.enquiries;
type Status = "new" | "handled";
type Page = { rows: StaffEnquiryRow[]; next: string | null };
type Failed = "forbidden" | "server" | "retry" | { refused: string };
const EMAIL_CHIP = { queued: "warn", sent: "ok", failed: "danger", not_sent: "danger" } as const;

/**
 * The staff Enquiries list (B1 part 2, `/admin/enquiries`): bulk-order enquiries, New or Handled,
 * newest first, 50 at a time with Load more. Each read is audited by the server. A row shows the
 * buyer's contact details and request, and what became of the inbox email; one that failed or was
 * never sent (over the inbox cap) says so, because this list is then the only copy staff see.
 * "Mark handled" sends the `rev` the row was read at: a 409 `stale` puts the fresh row in place.
 * Never polls (a background call would keep the staff session alive).
 */
export function EnquiriesPanel() {
  const me = useStaff();
  if (!hasCap(me, "enquiries.read")) return <p className="empty">{COPY.noAccess}</p>;
  return <Panel canAct={hasCap(me, "enquiries.act")} />;
}

const loadFailure = (res: Extract<AdminResult<unknown>, { ok: false }>): Failed =>
  res.status === 403
    ? "forbidden"
    : res.status >= 500
      ? "server"
      : res.status === 0
        ? "retry"
        : { refused: res.error === "network" ? String(res.status) : res.error };

function actionFailure(res: Extract<AdminResult<unknown>, { ok: false }>): string {
  const f = COPY.actionFailed;
  if (res.status === 0) return f.noAnswer;
  if (res.status === 403) return f.forbidden;
  if (res.status >= 500) return f.server;
  return Object.hasOwn(f, res.error) ? f[res.error as keyof typeof f] : f.other;
}

function Panel({ canAct }: { canAct: boolean }) {
  const [status, setStatus] = useState<Status>("new");
  const [rows, setRows] = useState<StaffEnquiryRow[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [failed, setFailed] = useState<Failed | null>(null);
  const [busy, setBusy] = useState(false);
  const [marking, setMarking] = useState<string | null>(null);
  const [said, setSaid] = useState<{ tone: "status" | "alert"; text: string } | null>(null);
  const saidRef = useRef<HTMLDivElement>(null);
  const turn = useRef(0);

  const load = useCallback((which: Status, after?: string) => {
    const mine = ++turn.current;
    const q = `?status=${which}${after ? `&after=${after}` : ""}`;
    void adminFetch<Page>(`/api/admin/enquiries${q}`).then((res) => {
      if (mine !== turn.current) return;
      setBusy(false);
      if (!res.ok) {
        if (res.status === 403) setRows(null); // this account may no longer read them
        setFailed(loadFailure(res));
        return;
      }
      setFailed(null);
      setRows((prev) => [...(after ? (prev ?? []) : []), ...res.data.rows]);
      setNext(res.data.next);
    });
  }, []);
  useEffect(() => load("new"), [load]);
  useEffect(() => {
    if (said) saidRef.current?.focus();
  }, [said]);

  const show = (s: Status) => {
    setStatus(s);
    setRows(null);
    setSaid(null);
    setBusy(true);
    load(s);
  };

  const mark = async (row: StaffEnquiryRow) => {
    if (marking !== null) return;
    setMarking(row.id);
    setSaid(null);
    const res = await adminFetch<{ enquiry: StaffEnquiryRow }>(
      `/api/admin/enquiries/${row.id}/handled`,
      { method: "POST", body: { expectedRev: row.rev } },
    );
    setMarking(null);
    const fresh = res.ok ? res.data.enquiry : (res.data as { enquiry?: StaffEnquiryRow })?.enquiry;
    if (fresh) setRows((prev) => prev?.map((r) => (r.id === fresh.id ? fresh : r)) ?? null);
    // The row's button goes away either way, so focus moves to what happened.
    setSaid(
      res.ok
        ? { tone: "status", text: COPY.handledDone }
        : { tone: "alert", text: actionFailure(res) },
    );
  };

  const cols = canAct ? 5 : 4;
  return (
    <section className="panel" aria-labelledby="h-enq">
      <div className="panel-head">
        <h2 id="h-enq" className="sr-only">
          {COPY.tableLabel}
        </h2>
        <div className="seg" role="group" aria-label={COPY.statusLabel}>
          {(["new", "handled"] as const).map((s) => (
            <button key={s} type="button" aria-pressed={status === s} onClick={() => show(s)}>
              {COPY.statuses[s]}
            </button>
          ))}
        </div>
        <button type="button" className="btn sm" onClick={() => show(status)} disabled={busy}>
          {COPY.refresh}
        </button>
      </div>
      {said && (
        <div
          ref={saidRef}
          tabIndex={-1}
          className={said.tone === "status" ? "msg-said" : "signout-error"}
          role={said.tone}
        >
          <span>{said.text}</span>
        </div>
      )}
      {failed && (
        <div className="signout-error" role="alert">
          <span>
            {failed === "forbidden"
              ? COPY.forbidden
              : failed === "server"
                ? COPY.serverFailed
                : typeof failed === "object"
                  ? COPY.refused(failed.refused)
                  : COPY.loadFailed}
          </span>
          {(failed === "retry" || failed === "server") && (
            <button type="button" className="btn sm" onClick={() => show(status)}>
              {COPY.retry}
            </button>
          )}
        </div>
      )}
      {(rows !== null || !failed) && (
        <div className="tbl-wrap flush" tabIndex={0} role="region" aria-label={COPY.tableLabel}>
          <table className="tbl" style={{ minWidth: "56rem" }}>
            <thead>
              <tr>
                <th scope="col">{COPY.cols.when}</th>
                <th scope="col">{COPY.cols.buyer}</th>
                <th scope="col">{COPY.cols.request}</th>
                <th scope="col">{COPY.cols.email}</th>
                {canAct && <th scope="col">{COPY.cols.action}</th>}
              </tr>
            </thead>
            <tbody aria-busy={busy || rows === null}>
              {rows?.map((r) => (
                <tr key={r.id}>
                  <td className="num">{formatWhen(r.createdAt)}</td>
                  <td>
                    <strong>{r.name}</strong>
                    <br />
                    {r.phone ? (
                      <a className="mono" href={`tel:${r.phone}`}>
                        {`+91 ${r.phone.slice(-10, -5)} ${r.phone.slice(-5)}`}
                      </a>
                    ) : (
                      <span className="muted">{COPY.removed}</span>
                    )}
                    <br />
                    {r.email ? (
                      <a href={`mailto:${r.email}`}>{r.email}</a>
                    ) : (
                      <span className="muted">{COPY.removed}</span>
                    )}
                  </td>
                  <td>
                    {r.productSlug && <span className="muted">{COPY.product(r.productSlug)}</span>}
                    <p className="enq-text">{r.request}</p>
                  </td>
                  <td>
                    <span className={`chip ${EMAIL_CHIP[r.emailState]}`}>
                      {COPY.emailStates[r.emailState]}
                    </span>
                    {(r.emailState === "failed" || r.emailState === "not_sent") && (
                      <p className="muted enq-hint">{COPY.emailHint[r.emailState]}</p>
                    )}
                  </td>
                  {canAct && (
                    <td>
                      {r.status === "handled" ? (
                        <span className="muted">
                          {COPY.handledBy(
                            r.handledAt ? formatWhen(r.handledAt) : "",
                            r.handledBy ?? "",
                          )}
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="btn sm"
                          onClick={() => void mark(r)}
                          disabled={marking !== null}
                        >
                          {marking === r.id ? COPY.marking : COPY.markHandled}
                          <span className="sr-only">{COPY.markFor(r.name)}</span>
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
              {rows?.length === 0 && (
                <tr>
                  <td colSpan={cols} className="empty">
                    <strong>{COPY.empty[status]}</strong>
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
                  load(status, next);
                }}
                disabled={busy}
              >
                {COPY.more}
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
