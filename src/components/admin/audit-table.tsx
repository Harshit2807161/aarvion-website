"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { AuditRowView } from "@/server/admin/audit-view";
import { adminFetch } from "./admin-api";
import { ADMIN_COPY } from "./admin-copy";
import { formatWhen } from "./rx-queue";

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

/** A pasted record id as the API wants it: trimmed, and an order number in capitals. */
export function normaliseRecordId(type: string, raw: string): string {
  const id = raw.trim();
  return type === "order" && /^aar-/i.test(id) ? id.toUpperCase() : id;
}

const metaLine = (meta: AuditRowView["meta"]) =>
  Object.entries(meta)
    .slice(0, META_SHOWN)
    .map(([k, v]) => `${k.replace(/_/g, " ")} ${String(v)}`)
    .join(" · ");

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
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(true);
  const [needType, setNeedType] = useState(false); // a record id was typed with no record type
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
      setFailed(!res.ok);
      if (!res.ok) return;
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
    setBusy(true);
    load(f);
  };
  /** Ask with the typed id; an id with no record type is not sent (the API refuses it). */
  const ask = (f: Filter) => {
    const targetId = normaliseRecordId(f.targetType, draftId);
    setNeedType(targetId !== "" && f.targetType === "");
    if (targetId !== "" && f.targetType === "") {
      const typed = draftId; // the list shows the other filters; the typed id stays for the fix
      apply({ ...f, targetId: "" });
      setDraftId(typed);
      return;
    }
    apply({ ...f, targetId });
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
        <div className="field">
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
            aria-invalid={needType || undefined}
            aria-describedby={needType ? "au-id-err" : undefined}
          />
          {needType && (
            <span className="err" id="au-id-err" role="alert" style={{ display: "block" }}>
              {COPY.needType}
            </span>
          )}
        </div>
        <button type="submit" className="btn">
          {COPY.apply}
        </button>
        {filtered && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              setNeedType(false);
              apply(NONE);
            }}
          >
            {COPY.clear}
          </button>
        )}
      </form>
      {failed && (
        <div className="signout-error" role="alert">
          <span>{COPY.loadFailed}</span>
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              setBusy(true);
              load(last.current.f, last.current.before);
            }}
          >
            {ADMIN_COPY.retry}
          </button>
        </div>
      )}
      <div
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
                <td className="num">{formatWhen(r.at)}</td>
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
                  {Object.keys(r.meta).length > 0 && (
                    <span className="sub">{metaLine(r.meta)}</span>
                  )}
                </td>
                <td className="mono">
                  {r.target.id === "" ? (
                    <span className="muted" aria-label="none">
                      –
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
            {rows === null && !failed && (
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
      </div>
    </section>
  );
}
