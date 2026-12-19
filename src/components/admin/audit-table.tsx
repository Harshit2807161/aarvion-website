"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { AuditRowView } from "@/server/admin/audit-view";
import {
  normaliseRecordId,
  ORDER_NUMBER,
  recordIdFits,
  type AuditTargetType,
} from "@/lib/audit-record";
import { TableScroll } from "./table-scroll";
import { adminFetch } from "./admin-api";
import { ADMIN_COPY } from "./admin-copy";
import { auditMetaLines } from "./audit-meta";

const COPY = ADMIN_COPY.audit;
const ACTIONS = Object.keys(COPY.actions) as (keyof typeof COPY.actions)[];
const TYPES = Object.keys(COPY.types) as (keyof typeof COPY.types)[];
/** At most this many meta pairs under a row's action; the rest are in the API's reply. */
const META_SHOWN = 6;

type Filter = { action: string; targetType: string; targetId: string };
const NONE: Filter = { action: "", targetType: "", targetId: "" };

function queryOf(f: Filter, before?: string): string {
  const q = new URLSearchParams();
  if (f.action) q.set("action", f.action);
  if (f.targetType) q.set("targetType", f.targetType);
  if (f.targetId) q.set("targetId", f.targetId);
  if (before) q.set("before", before);
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** "15 Dec, 4:30 pm" in India time; with the year when it is not this year. */
export function formatAuditWhen(iso: string, now = Date.now()): string {
  const d = new Date(iso);
  const part = (o: Intl.DateTimeFormatOptions, at = d) =>
    new Intl.DateTimeFormat("en-IN", { ...o, timeZone: "Asia/Kolkata" }).format(at);
  const year =
    part({ year: "numeric" }) === part({ year: "numeric" }, new Date(now))
      ? ""
      : ` ${part({ year: "numeric" })}`;
  return `${part({ day: "numeric", month: "short" })}${year}, ${part({ hour: "numeric", minute: "2-digit", hour12: true })}`;
}

/** The sentence for an id that does not fit its record type. */
const idMessage = (type: string) =>
  type === "order"
    ? COPY.idInvalid.order
    : type === "product"
      ? COPY.idInvalid.product
      : type === "category"
        ? COPY.idInvalid.category
        : COPY.idInvalid.id;

type Failure = "invalid" | "forbidden" | "notfound" | "retry" | "limited" | "refused";

const metaLine = (meta: AuditRowView["meta"]) =>
  auditMetaLines(meta).slice(0, META_SHOWN).join(" · ");

/**
 * The audit trail (`GET /api/admin/audit`): newest first, filtered by action, record type and
 * record id, 50 a page; "Load older entries" asks for the page before the last row's time. It
 * only reads: nothing here can change an entry. A system row shows as "System"; the order status
 * row of a staff payment capture shows the staff member who captured it.
 */
export function AuditTable() {
  const [filter, setFilter] = useState<Filter>(NONE); // what the list was asked with
  const [draftId, setDraftId] = useState(""); // the record id being typed
  const [rows, setRows] = useState<AuditRowView[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [refusedCode, setRefusedCode] = useState("");
  const [busy, setBusy] = useState(true);
  const [idProblem, setIdProblem] = useState<string | null>(null); // shown on the record id field
  const turn = useRef(0);
  const last = useRef<{ f: Filter; before?: string }>({ f: NONE }); // what a retry asks again

  const load = useCallback((f: Filter, before?: string) => {
    const mine = ++turn.current;
    last.current = { f, before };
    void adminFetch<{ rows: AuditRowView[]; next: string | null }>(
      `/api/admin/audit${queryOf(f, before)}`,
    ).then((res) => {
      if (mine !== turn.current) return; // an answer for a filter no longer asked for
      setBusy(false);
      if (!res.ok) {
        const kind: Failure =
          res.status === 400
            ? "invalid"
            : res.status === 403
              ? "forbidden"
              : res.status === 404
                ? "notfound"
                : res.status === 429
                  ? "limited" // waiting helps
                  : res.status === 0 || res.status >= 500
                    ? "retry" // no answer or a server error: asking again may work
                    : "refused";
        setFailure(kind);
        // A refusal with no JSON body reaches us as "network": name the status instead.
        if (kind === "refused")
          setRefusedCode(res.error === "network" ? String(res.status) : res.error);
        if (kind === "invalid") setIdProblem(COPY.idInvalid.server);
        // The rows of an earlier answer stay under a failed "Load older", but not when the
        // account may no longer read the trail.
        if (kind === "forbidden" || (kind !== "retry" && !before)) {
          setRows(null);
          setNext(null);
        }
        return;
      }
      setFailure(null);
      setRows((prev) => {
        const seen = new Set(before ? (prev ?? []).map((r) => r.id) : []);
        return [...(before ? (prev ?? []) : []), ...res.data.rows.filter((r) => !seen.has(r.id))];
      });
      setNext(res.data.next);
    });
  }, []);
  useEffect(() => load(NONE), [load]);

  const apply = (f: Filter) => {
    setFilter(f);
    setDraftId(f.targetId);
    setRows(null);
    setNext(null);
    setFailure(null);
    setIdProblem(null);
    setBusy(true);
    load(f);
  };
  /**
   * Ask with the typed id, checked against the record type with the server's own patterns: an id
   * that does not fit (or has no type) is not sent. The other filters still apply, and the typed
   * text stays for the fix.
   */
  const ask = (given: Filter) => {
    const typed = draftId;
    // An order number is only ever an order's: it needs no record type chosen (V3 m2).
    const type =
      given.targetType === "" && ORDER_NUMBER.test(normaliseRecordId("order", typed))
        ? "order"
        : given.targetType;
    const f = { ...given, targetType: type };
    const id = normaliseRecordId(type, typed);
    const problem =
      id === ""
        ? null
        : type === ""
          ? COPY.needType
          : recordIdFits(type as AuditTargetType, id)
            ? null
            : idMessage(type);
    apply({ ...f, targetId: problem ? "" : id });
    if (problem) {
      setDraftId(typed);
      setIdProblem(problem);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    ask(filter);
  };
  const filtered = filter.action !== "" || filter.targetType !== "" || filter.targetId !== "";

  return (
    <section className="panel audit" aria-labelledby="h-audit">
      <div className="panel-head">
        <h2 id="h-audit">{COPY.title}</h2>
      </div>
      <form className="toolbar audit-filter" onSubmit={submit} aria-label={COPY.filterLabel}>
        <div className="field">
          <label htmlFor="au-action">{COPY.actionLabel}</label>
          <select
            id="au-action"
            className="select"
            value={filter.action}
            onChange={(e) => ask({ ...filter, action: e.target.value })}
          >
            <option value="">{COPY.actionAll}</option>
            {ACTIONS.map((a) => (
              <option key={a} value={a}>
                {COPY.actions[a]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="au-type">{COPY.typeLabel}</label>
          <select
            id="au-type"
            className="select"
            value={filter.targetType}
            onChange={(e) => ask({ ...filter, targetType: e.target.value })}
          >
            <option value="">{COPY.typeAll}</option>
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {COPY.types[t]}
              </option>
            ))}
          </select>
        </div>
        <div className={idProblem ? "field invalid" : "field"}>
          <label htmlFor="au-id">{COPY.recordLabel}</label>
          <input
            id="au-id"
            className="input"
            type="search"
            autoComplete="off"
            maxLength={64}
            placeholder={COPY.recordPlaceholder}
            value={draftId}
            onChange={(e) => setDraftId(e.target.value)}
            aria-invalid={idProblem !== null || undefined}
            aria-describedby={idProblem ? "au-id-err" : undefined}
          />
        </div>
        <button type="submit" className="btn">
          {COPY.apply}
        </button>
        {filtered && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              apply(NONE);
            }}
          >
            {COPY.clear}
          </button>
        )}
        {idProblem && (
          <p className="id-err" id="au-id-err" role="alert">
            {idProblem}
          </p>
        )}
      </form>
      {failure && failure !== "invalid" && (
        <div className="signout-error" role="alert">
          <span>
            {failure === "forbidden"
              ? COPY.noAccess
              : failure === "notfound"
                ? COPY.notFound
                : failure === "limited"
                  ? COPY.rateLimited
                  : failure === "refused"
                    ? COPY.refused(refusedCode)
                    : COPY.loadFailed}
          </span>
          {(failure === "retry" || failure === "limited") && (
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                setFailure(null); // the alert goes at once: the load shows as busy or "Loading"
                setBusy(true);
                load(last.current.f, last.current.before);
              }}
            >
              {ADMIN_COPY.retry}
            </button>
          )}
        </div>
      )}
      {(rows !== null || failure === null) && (
        <TableScroll
          className="tbl-wrap flush"
          tabIndex={0}
          role="region"
          aria-label={COPY.tableLabel}
          style={{ border: 0, borderRadius: 0 }}
        >
          <table className="tbl" style={{ minWidth: "44rem" }}>
            <thead>
              <tr>
                <th scope="col">{COPY.cols.when}</th>
                <th scope="col">{COPY.cols.who}</th>
                <th scope="col">{COPY.cols.what}</th>
                <th scope="col">{COPY.cols.record}</th>
              </tr>
            </thead>
            <tbody aria-busy={busy}>
              {rows?.map((r) => (
                <tr key={r.id}>
                  <td className="num">
                    <time dateTime={r.at}>{formatAuditWhen(r.at)}</time>
                  </td>
                  <td>
                    {r.actor === "system" ? (
                      COPY.system
                    ) : (
                      <>
                        {r.actor.role === "customer"
                          ? COPY.customer
                          : (r.actor.name ?? COPY.removedStaff)}
                        {r.actor.role !== "customer" && (
                          <span className="sub">
                            {ADMIN_COPY.roles[r.actor.role as keyof typeof ADMIN_COPY.roles] ??
                              r.actor.role}
                            {r.via ? `, ${COPY.viaPaid}` : ""}
                          </span>
                        )}
                      </>
                    )}
                  </td>
                  <td>
                    {COPY.actions[r.action] ?? r.action}
                    {metaLine(r.meta) !== "" && <span className="sub">{metaLine(r.meta)}</span>}
                  </td>
                  <td className="mono">
                    {r.target.id === "" ? (
                      <span className="muted">
                        <span aria-hidden="true">–</span>
                        <span className="sr-only">{COPY.none}</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="id-btn id"
                        title={COPY.filterRecord}
                        onClick={() =>
                          apply({ ...filter, targetType: r.target.type, targetId: r.target.id })
                        }
                      >
                        {r.target.label ?? r.target.id}
                        <span className="sr-only">. {COPY.filterRecord}</span>
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {rows?.length === 0 && (
                <tr>
                  <td colSpan={4} className="empty">
                    <strong>{COPY.empty}</strong>
                    {COPY.emptyHint}
                  </td>
                </tr>
              )}
              {rows === null && failure === null && (
                <tr>
                  <td colSpan={4} className="empty">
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
                  load(filter, next);
                }}
                disabled={busy}
              >
                {COPY.more}
              </button>
            )}
            <span>{COPY.foot}</span>
          </div>
        </TableScroll>
      )}
    </section>
  );
}
