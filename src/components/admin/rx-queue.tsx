"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { RxQueueRow } from "@/server/admin/rx-queue";
import type { RxStatus } from "@/server/prescriptions/review";
import { adminFetch } from "./admin-api";
import { readFailureText, type ReadFailure } from "./read-failure";
import { ADMIN_COPY } from "./admin-copy";
import { hasCap, useStaff } from "./admin-shell";
import { formatAge } from "./dashboard";

const COPY = ADMIN_COPY.rx;
const TABS = ["pending", "approved", "rejected"] as const satisfies readonly RxStatus[];

/** The Rx's short code on screen: the last six characters of its id (the dashboard's). */
export const rxCode = (id: string) => id.slice(-6);

/** "12 Dec, 2:25 pm" in India time, the prototype's short date. */
export function formatWhen(iso: string): string {
  const d = new Date(iso);
  const part = (o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-IN", { ...o, timeZone: "Asia/Kolkata" }).format(d);
  return `${part({ day: "numeric", month: "short" })}, ${part({ hour: "numeric", minute: "2-digit", hour12: true })}`;
}

export const reviewHref = (id: string) => `/admin/prescriptions/${id}`;

/** The pharmacist's queue: three tabs over `GET /api/admin/prescriptions`; a row opens the review. */
export function RxQueue() {
  return hasCap(useStaff(), "rx.read") ? <Queue /> : <p className="empty">{COPY.noAccess}</p>;
}

type Loaded = { tab: RxStatus; rows: RxQueueRow[]; next: string | null };

function Queue() {
  const router = useRouter();
  const [tab, setTab] = useState<RxStatus>("pending");
  const [data, setData] = useState<Loaded | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [failure, setFailure] = useState<ReadFailure>({ status: 0, error: "network" });
  const [more, setMore] = useState(false); // a "Load more" is in flight
  const [now, setNow] = useState(() => Date.now());
  const [cursor, setCursor] = useState(0); // the one row in the tab order
  const turn = useRef(0); // the newest request: an older answer is dropped
  const body = useRef<HTMLTableSectionElement>(null);

  const load = useCallback((which: RxStatus, after?: string) => {
    const mine = ++turn.current;
    const qs = `status=${which}${after === undefined ? "" : `&after=${after}`}`;
    void adminFetch<{ rows: RxQueueRow[]; next: string | null }>(
      `/api/admin/prescriptions?${qs}`,
    ).then((res) => {
      if (mine !== turn.current) return; // another tab or reload was asked for since
      setMore(false);
      if (!res.ok) {
        setFailure(res);
        setState("failed");
        return;
      }
      setNow(Date.now());
      setState("ready");
      setData((prev) => ({
        tab: which,
        rows:
          after !== undefined && prev?.tab === which
            ? [...prev.rows, ...res.data.rows]
            : res.data.rows,
        next: res.data.next,
      }));
    });
  }, []);

  useEffect(() => load("pending"), [load]);

  const pick = (t: RxStatus) => {
    if (t === tab) return;
    setTab(t);
    setData(null);
    setCursor(0);
    setState("loading");
    load(t);
  };
  const retry = () => {
    setState("loading");
    load(tab);
  };
  const loadMore = (after: string) => {
    setMore(true);
    load(tab, after);
  };

  const rows = data?.rows ?? [];
  const open = (id: string) => router.push(reviewHref(id));
  const move = (to: number) => {
    const i = Math.min(rows.length - 1, Math.max(0, to));
    setCursor(i);
    body.current?.querySelectorAll<HTMLElement>("tr")[i]?.focus();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTableRowElement>, i: number) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "ArrowDown") move(i + 1);
    else if (e.key === "ArrowUp") move(i - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(rows.length - 1);
    else if (e.key === "Enter") open(rows[i]!.id);
    else return;
    e.preventDefault();
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{COPY.title}</h1>
          <p>{COPY.sub}</p>
        </div>
      </div>
      <p className="sr-only" id="rx-grid-hint">
        {COPY.gridHint}
      </p>
      <div className="toolbar">
        <div className="seg" role="group" aria-label={COPY.filterLabel}>
          {TABS.map((t) => (
            <button key={t} type="button" aria-pressed={tab === t} onClick={() => pick(t)}>
              {COPY.tabs[t]}
            </button>
          ))}
        </div>
      </div>
      {state === "failed" && (
        <div className="signout-error" role="alert">
          <span>{readFailureText(ADMIN_COPY.readFailure.subjects.rxQueue, failure)}</span>
          <button type="button" className="btn sm" onClick={retry}>
            {COPY.retry}
          </button>
        </div>
      )}
      {state === "loading" && !data && <p role="status">{COPY.loading}</p>}
      {data && (
        <div
          className="tbl-wrap"
          tabIndex={0}
          role="region"
          aria-label={COPY.tableLabel}
          aria-busy={state === "loading"}
        >
          <table className="tbl" aria-describedby="rx-grid-hint" style={{ minWidth: "52rem" }}>
            <thead>
              <tr>
                <th scope="col">{COPY.cols.rx}</th>
                <th scope="col">{COPY.cols.customer}</th>
                <th scope="col">{COPY.cols.order}</th>
                <th scope="col">{COPY.cols.file}</th>
                <th scope="col">{COPY.cols.uploaded}</th>
                <th scope="col" className="r">
                  {COPY.cols.waiting}
                </th>
                <th scope="col">{COPY.cols.status}</th>
              </tr>
            </thead>
            <tbody ref={body}>
              {rows.map((r, i) => (
                <tr
                  key={r.id}
                  tabIndex={i === cursor ? 0 : -1}
                  onKeyDown={(e) => onKeyDown(e, i)}
                  onFocus={(e) => e.target === e.currentTarget && setCursor(i)}
                  onClick={(e) => {
                    if (!(e.target as HTMLElement).closest("a")) open(r.id);
                  }}
                >
                  <td>
                    <Link
                      className="id"
                      href={reviewHref(r.id)}
                      prefetch={false}
                      tabIndex={-1}
                      aria-label={COPY.open(rxCode(r.id))}
                    >
                      {rxCode(r.id)}
                    </Link>
                  </td>
                  <td>{r.patientName}</td>
                  <td className="num">
                    <span title={r.orders.map((o) => o.number).join(", ")}>
                      {r.orders[0]?.number}
                      {r.orders.length > 1 && (
                        <>
                          {" "}
                          <span className="muted">+{r.orders.length - 1}</span>
                        </>
                      )}
                    </span>
                  </td>
                  <td>{r.kind === "pdf" ? COPY.pdf(r.pages) : COPY.photo}</td>
                  <td className="num">{formatWhen(r.uploadedAt)}</td>
                  <td className="r age">
                    {r.status === "pending" ? (
                      formatAge(r.uploadedAt, now)
                    ) : (
                      <span aria-label={COPY.decided}>–</span>
                    )}
                  </td>
                  <td>
                    <span
                      className={`chip ${r.status === "approved" ? "ok" : r.status === "rejected" ? "danger" : "warn"}`}
                    >
                      {COPY.status[r.status]}
                    </span>
                  </td>
                </tr>
              ))}
              {rows.length === 0 && state === "ready" && (
                <tr>
                  <td colSpan={7} className="empty">
                    {COPY.empty[tab]}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <div className="tbl-foot">
            <span>{(tab === "pending" ? COPY.shown : COPY.shownDecided)(rows.length)}</span>
            {data.next && (
              <button
                type="button"
                className="btn sm"
                disabled={more}
                onClick={() => loadMore(data.next!)}
              >
                {COPY.more}
              </button>
            )}
            <span>{COPY.foot}</span>
          </div>
        </div>
      )}
    </>
  );
}
