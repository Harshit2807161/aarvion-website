"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { StaffRow } from "@/server/admin/staff";
import { TableScroll } from "./table-scroll";
import { adminFetch } from "./admin-api";
import { ADMIN_COPY } from "./admin-copy";
import { hasCap, useStaff } from "./admin-shell";
import { AuditTable } from "./audit-table";
import { formatAge } from "./dashboard";

const COPY = ADMIN_COPY.staff;
const ROLE_CHIP = { pharmacist: "ok", operations: "active", admin: "neutral" } as const;

/** A `StaffRow` as the API sends it: the date is its ISO string. */
export type StaffRowJson = Omit<StaffRow, "lastLoginAt"> & { lastLoginAt: string | null };

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0]!.toUpperCase())
    .join("");

/**
 * `/admin/staff`: who has staff access, read only (roles change from the command line, never
 * here), and, for an admin, the audit trail below it. There is no phone or email column: the list
 * holds neither (DPDP minimisation).
 */
export function StaffPage() {
  const me = useStaff();
  if (!hasCap(me, "staff.read")) return <p className="empty">{COPY.noAccess}</p>;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{COPY.title}</h1>
          <p>{COPY.sub}</p>
        </div>
      </div>
      <p className="lock-note">
        <svg className="icon sm" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <rect x="5" y="11" width="14" height="9" rx="2" />
          <path d="M8 11V8a4 4 0 0 1 8 0v3" />
        </svg>
        <span>{COPY.lockNote}</span>
      </p>
      <StaffTable />
      {hasCap(me, "audit.read") && <AuditTable />}
    </>
  );
}

function StaffTable() {
  const [rows, setRows] = useState<StaffRowJson[] | null>(null);
  const [failed, setFailed] = useState<"retry" | "forbidden" | { refused: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const turn = useRef(0);

  const load = useCallback(() => {
    const mine = ++turn.current;
    void adminFetch<{ rows: StaffRowJson[] }>("/api/admin/staff").then((res) => {
      if (mine !== turn.current) return;
      setNow(Date.now());
      if (!res.ok) {
        // A 403: this account may no longer read the list, so what was shown goes.
        if (res.status === 403) setRows(null);
        // Asking again can only help when there was no answer or the server failed.
        setFailed(
          res.status === 403
            ? "forbidden"
            : res.status === 0 || res.status >= 500
              ? "retry"
              : { refused: res.error === "network" ? String(res.status) : res.error },
        );
        return;
      }
      setFailed(null);
      setRows(res.data.rows);
    });
  }, []);
  useEffect(() => load(), [load]);

  const count = (role: StaffRowJson["role"]) => rows?.filter((r) => r.role === role).length ?? 0;
  return (
    <>
      {failed && (
        <div className="signout-error" role="alert">
          <span>
            {failed === "forbidden"
              ? COPY.forbidden
              : typeof failed === "object"
                ? COPY.refused(failed.refused)
                : COPY.loadFailed}
          </span>
          {failed === "retry" && (
            <button type="button" className="btn sm" onClick={load}>
              {COPY.retry}
            </button>
          )}
        </div>
      )}
      {(rows !== null || !failed) && (
        <TableScroll className="tbl-wrap" tabIndex={0} role="region" aria-label={COPY.tableLabel}>
          <table className="tbl" style={{ minWidth: "40rem" }}>
            <thead>
              <tr>
                <th scope="col">{COPY.cols.name}</th>
                <th scope="col">{COPY.cols.role}</th>
                <th scope="col">{COPY.cols.reg}</th>
                <th scope="col">{COPY.cols.status}</th>
                <th scope="col" className="r">
                  {COPY.cols.last}
                </th>
              </tr>
            </thead>
            <tbody aria-busy={rows === null}>
              {rows?.map((s) => (
                <tr key={s.id}>
                  <td>
                    <span className="who">
                      <span className="avatar" aria-hidden="true">
                        {initials(s.displayName)}
                      </span>
                      <strong>{s.displayName}</strong>
                    </span>
                  </td>
                  <td>
                    <span className={`chip ${ROLE_CHIP[s.role] ?? "neutral"}`}>
                      {ADMIN_COPY.roles[s.role] ?? s.role}
                    </span>
                  </td>
                  <td className="mono">
                    {s.pharmacistRegNo ?? (
                      <span className="muted">
                        <span aria-hidden="true">–</span>
                        <span className="sr-only">{COPY.none}</span>
                      </span>
                    )}
                  </td>
                  <td>
                    <span className={`chip ${s.status === "active" ? "ok" : "danger"}`}>
                      {COPY.status[s.status] ?? s.status}
                    </span>
                  </td>
                  <td className="r age">
                    {s.lastLoginAt ? COPY.ago(formatAge(s.lastLoginAt, now)) : COPY.never}
                  </td>
                </tr>
              ))}
              {rows === null && (
                <tr>
                  <td colSpan={5} className="empty">
                    {COPY.loading}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <div className="tbl-foot">
            <span>
              {rows
                ? COPY.count(rows.length, count("pharmacist"), count("operations"), count("admin"))
                : ""}
            </span>
          </div>
        </TableScroll>
      )}
    </>
  );
}
