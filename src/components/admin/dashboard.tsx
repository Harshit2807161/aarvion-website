"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { DashboardCounts, StaffOrderRow } from "@/server/admin/orders";
import type { RxQueueRow } from "@/server/admin/rx-queue";
import { TableScroll } from "./table-scroll";
import { adminFetch } from "./admin-api";
import { readFailureText, type ReadFailure } from "./read-failure";
import { ADMIN_COPY } from "./admin-copy";
import { hasCap, useStaff } from "./admin-shell";

const COPY = ADMIN_COPY.dashboard;

/** Rows in each table; the pages behind "Open queue" and "Open orders" hold the rest. */
const ROWS = 5;

/**
 * Every queue count, in the order "Needs attention" lists them. Each is also the id of its section
 * on the queues page (`/admin/queues#checkBlocked`), which renders them in this order.
 */
export const QUEUE_KEYS = [
  "mismatches",
  "checkBlocked",
  "refundsBlocked",
  "codToCollect",
  "returnsOpen",
  "returnsCashDue",
  "rxLapsed",
  "deadNotifications",
] as const satisfies readonly (keyof DashboardCounts["queues"])[];
// A queue count with no key here would never be linked: this fails to compile until it is added.
const allQueuesListed: Exclude<
  keyof DashboardCounts["queues"],
  (typeof QUEUE_KEYS)[number]
> extends never
  ? true
  : never = true;
void allQueuesListed;

/** The prototype's ages: "12m", "2h 05m", "1d 3h". */
export function formatAge(from: string, now: number): string {
  const m = Math.max(0, Math.round((now - Date.parse(from)) / 60_000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${String(m % 60).padStart(2, "0")}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

const dayLine = (now: number) =>
  new Date(now).toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  });

type Loaded = {
  counts: DashboardCounts;
  rx: RxQueueRow[] | null;
  orders: StaffOrderRow[] | null;
  /** The table's own request failed on the last load (the counts and the other table are fine). */
  rxFailed: boolean;
  ordersFailed: boolean;
  at: number;
};

/**
 * The staff dashboard: what is waiting (five counts), the prescriptions waiting longest (only
 * for staff who may read prescriptions: operations never request them), the orders ready to
 * pack, and the queues that need a person. It loads once and again when the window regains focus
 * or "Refresh" is pressed; it never polls, because every request would slide the server's idle
 * window and a forgotten tab would keep the session alive for ever (see `AdminGate`).
 * A failed reload keeps what was shown and says so.
 */
export function Dashboard() {
  const me = useStaff();
  const canRx = hasCap(me, "rx.read");
  const canOrders = hasCap(me, "orders.read");
  const canQueues = hasCap(me, "queues.act");
  const [data, setData] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState<ReadFailure | null>(null);
  const [busy, setBusy] = useState(true); // the first load is under way
  const inflight = useRef(false);
  const [opened] = useState(() => Date.now()); // the date line before the first answer

  const load = useCallback(() => {
    if (inflight.current) return; // a focus right after a click is one load
    inflight.current = true;
    void Promise.all([
      adminFetch<DashboardCounts>("/api/admin/dashboard"),
      canRx
        ? adminFetch<{ rows: RxQueueRow[] }>(
            `/api/admin/prescriptions?status=pending&limit=${ROWS}`,
          )
        : null,
      canOrders
        ? adminFetch<{ rows: StaffOrderRow[] }>("/api/admin/orders?status=confirmed")
        : null,
    ]).then(([counts, rx, orders]) => {
      inflight.current = false;
      setBusy(false);
      if (!counts.ok) {
        setFailed(counts);
        return;
      }
      setFailed(null);
      // A table that failed to load keeps its previous rows (or none) and says so: the counts
      // are the page, but empty headers would read as "nothing waiting".
      setData((prev) => ({
        counts: counts.data,
        rx: rx?.ok ? rx.data.rows.slice(0, ROWS) : (prev?.rx ?? null),
        orders: orders?.ok ? orders.data.rows.slice(0, ROWS) : (prev?.orders ?? null),
        rxFailed: rx !== null && !rx.ok,
        ordersFailed: orders !== null && !orders.ok,
        at: Date.now(),
      }));
    });
  }, [canRx, canOrders]);

  const refresh = useCallback(() => {
    if (inflight.current) return;
    setBusy(true);
    load();
  }, [load]);

  useEffect(() => {
    load();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [load, refresh]);

  const counts = data?.counts;
  const now = data?.at ?? opened;
  const n = (v: number | undefined) => (v === undefined ? "–" : String(v));
  const attention = counts ? QUEUE_KEYS.filter((k) => counts.queues[k] > 0) : [];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{COPY.title}</h1>
          <p>{COPY.dateLine(dayLine(now))}</p>
        </div>
        <button type="button" className="btn" onClick={refresh} disabled={busy}>
          {COPY.refresh}
        </button>
      </div>
      {failed && (
        <div className="signout-error" role="alert">
          <span>{readFailureText(ADMIN_COPY.readFailure.subjects.dashboard, failed)}</span>
        </div>
      )}
      <ul className="counts" aria-label={COPY.countsLabel} aria-busy={busy}>
        <li>
          <RxCell canOpen={canRx}>
            <span className="count-l">{COPY.rx}</span>
            <span className="count-n">{n(counts?.rxPending)}</span>
            <span className="count-s">
              {data?.rx?.[0]
                ? COPY.oldest(formatAge(data.rx[0].uploadedAt, now))
                : counts?.rxPending === 0
                  ? COPY.queueClear
                  : ""}
            </span>
          </RxCell>
        </li>
        <li>
          <Link className="count" href="/admin/orders?queue=needs_confirm" prefetch={false}>
            <span className="count-l">{COPY.confirm}</span>
            <span className="count-n">{n(counts?.needsConfirm)}</span>
            <span className="count-s" />
          </Link>
        </li>
        <li>
          <Link className="count" href="/admin/orders?status=confirmed" prefetch={false}>
            <span className="count-l">{COPY.pack}</span>
            <span className="count-n">{n(counts?.toPack)}</span>
            <span className="count-s" />
          </Link>
        </li>
        <li>
          <Link className="count" href="/admin/orders?status=packed" prefetch={false}>
            <span className="count-l">{COPY.ship}</span>
            <span className="count-n">{n(counts?.toShip)}</span>
            <span className="count-s" />
          </Link>
        </li>
        <li>
          <Link className="count" href="/admin/orders" prefetch={false}>
            <span className="count-l">{COPY.todayLabel}</span>
            <span className="count-n">{n(counts?.today.total)}</span>
            <span className="count-s">
              {counts && (
                <>
                  {COPY.split(counts.today.prepaid, counts.today.cod)}
                  <br />
                  {COPY.todayNote}
                </>
              )}
            </span>
          </Link>
        </li>
      </ul>
      {/* Without the attention panel (a pharmacist has no queues) the tables take the whole width (V3 m14). */}
      <div className={canQueues ? "dash-grid" : "dash-grid solo"}>
        <div className="stack">
          {canRx && (
            <section className="panel" aria-labelledby="h-rx">
              <div className="panel-head">
                <h2 id="h-rx">{COPY.rxTitle}</h2>
                <Link href="/admin/prescriptions" prefetch={false}>
                  {COPY.rxOpen}
                </Link>
              </div>
              {data?.rxFailed && (
                <p className="empty" role="alert">
                  {COPY.rxFailed}
                </p>
              )}
              <TableScroll
                className="tbl-wrap flush"
                hidden={data?.rxFailed && !data.rx}
                tabIndex={0}
                role="region"
                aria-label={`${COPY.rxTitle}, scrollable`}
              >
                <table className="tbl narrow">
                  <thead>
                    <tr>
                      <th scope="col">{COPY.cols.rx}</th>
                      <th scope="col">{COPY.cols.patient}</th>
                      <th scope="col">{COPY.cols.order}</th>
                      <th scope="col" className="r">
                        {COPY.cols.waiting}
                      </th>
                      <th scope="col">
                        <span className="sr-only">{COPY.cols.action}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data?.rx?.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <span className="id">{r.id.slice(-6)}</span>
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
                        <td className="r age">{formatAge(r.uploadedAt, now)}</td>
                        <td className="r">
                          <Link
                            className="btn sm"
                            href={`/admin/prescriptions/${r.id}`}
                            prefetch={false}
                          >
                            {COPY.review}
                            <span className="sr-only"> {r.patientName}</span>
                          </Link>
                        </td>
                      </tr>
                    ))}
                    {data?.rx?.length === 0 && (
                      <tr>
                        <td colSpan={5} className="empty">
                          {COPY.rxEmpty}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </TableScroll>
            </section>
          )}
          {canOrders && (
            <section className="panel" aria-labelledby="h-pack">
              <div className="panel-head">
                <h2 id="h-pack">{COPY.packTitle}</h2>
                <Link href="/admin/orders?status=confirmed" prefetch={false}>
                  {COPY.packOpen}
                </Link>
              </div>
              {data?.ordersFailed && (
                <p className="empty" role="alert">
                  {COPY.packFailed}
                </p>
              )}
              <TableScroll
                className="tbl-wrap flush"
                hidden={data?.ordersFailed && !data.orders}
                tabIndex={0}
                role="region"
                aria-label={`${COPY.packLabel}, scrollable`}
              >
                <table className="tbl narrow">
                  <thead>
                    <tr>
                      <th scope="col">{COPY.cols.order}</th>
                      <th scope="col">{COPY.cols.customer}</th>
                      <th scope="col">{COPY.cols.items}</th>
                      <th scope="col">{COPY.cols.payment}</th>
                      <th scope="col" className="r">
                        {COPY.cols.age}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data?.orders?.map((o) => (
                      <tr key={o.number}>
                        <td>
                          <Link className="id" href={`/admin/orders/${o.number}`} prefetch={false}>
                            {o.number}
                          </Link>
                        </td>
                        <td>{o.customerName}</td>
                        <td className="items-cell">{o.itemsLabel}</td>
                        <td>
                          <span className={o.method === "cod" ? "chip neutral" : "chip ok"}>
                            {o.method === "cod" ? COPY.cod : COPY.online}
                          </span>
                        </td>
                        <td className="r age">{formatAge(o.updatedAt, now)}</td>
                      </tr>
                    ))}
                    {data?.orders?.length === 0 && (
                      <tr>
                        <td colSpan={5} className="empty">
                          {COPY.packEmpty}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </TableScroll>
            </section>
          )}
        </div>
        <div className="stack">
          {canQueues && (
            <section className="panel" aria-labelledby="h-attn">
              <div className="panel-head">
                <h2 id="h-attn">{COPY.attention}</h2>
              </div>
              {counts && attention.length === 0 ? (
                <p className="empty">{COPY.attentionEmpty}</p>
              ) : (
                <ul className="attn">
                  {attention.map((k) => (
                    <li key={k}>
                      <Link href={`/admin/queues#${k}`} prefetch={false}>
                        <span>{COPY.queues[k]}</span>
                        <span className="attn-n">{counts!.queues[k]}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </div>
      </div>
    </>
  );
}

/**
 * The "Rx awaiting review" cell: a link to the queue for staff who may read prescriptions, a
 * plain count for the rest (operations see the number but the page behind it is not theirs).
 */
function RxCell({ canOpen, children }: { canOpen: boolean; children: ReactNode }) {
  return canOpen ? (
    <Link className="count" href="/admin/prescriptions" prefetch={false}>
      {children}
    </Link>
  ) : (
    <div className="count">{children}</div>
  );
}
