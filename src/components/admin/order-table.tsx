"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Rupees } from "@/components/base/rupees";
import type { StaffOrderRow } from "@/server/admin/orders";
import type { OrderStatus } from "@/server/orders/status";
import { TableScroll } from "./table-scroll";
import { adminFetch } from "./admin-api";
import { readFailureText, type ReadFailure } from "./read-failure";
import { ADMIN_COPY } from "./admin-copy";
import { formatAge } from "./dashboard";
import { PayChip, RxChip, StatusChip } from "./order-parts";

const COPY = ADMIN_COPY.orders;

/** The order number the server accepts, so a typo is caught before a request. */
const NUMBER_RE = /^AAR-\d{4}-\d{5,}$/;
/** The order statuses, in the screen's order: `statusChip` is typed over every `OrderStatus`. */
const ORDER_STATUSES = Object.keys(ADMIN_COPY.orders.statusChip) as OrderStatus[];
const METHODS = ["prepaid", "cod"] as const;
type Method = (typeof METHODS)[number];
const QUEUES = [
  "check_blocked",
  "refund_blocked",
  "refund_pending",
  "cod_to_collect",
  "return_open",
  "needs_confirm",
] as const;
type Queue = (typeof QUEUES)[number];

/** What the address asks for: only values the server knows (anything else is dropped). */
type Filters = { status?: OrderStatus; queue?: Queue; number?: string; method?: Method };

function filtersOf(p: URLSearchParams): Filters {
  const status = p.get("status");
  const queue = p.get("queue");
  const number = p.get("number");
  const method = p.get("method");
  return {
    ...(ORDER_STATUSES.includes(status as OrderStatus) && { status: status as OrderStatus }),
    ...(QUEUES.includes(queue as Queue) && { queue: queue as Queue }),
    ...(number && NUMBER_RE.test(number) && { number }),
    ...(METHODS.includes(method as Method) && { method: method as Method }),
  };
}

/** The query string in the server's own order, so one filter set has one URL. */
function queryOf(f: Filters, after?: string): string {
  const q = new URLSearchParams();
  if (f.status) q.set("status", f.status);
  if (f.queue) q.set("queue", f.queue);
  if (f.number) q.set("number", f.number);
  if (f.method) q.set("method", f.method);
  if (after) q.set("after", after);
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** `f` less one filter. */
const without = (f: Filters, k: keyof Filters): Filters => {
  const rest = { ...f };
  delete rest[k];
  return rest;
};

type Page = { rows: StaffOrderRow[]; next: string | null };

/**
 * The staff order list (`/admin/orders`): the status, payment and queue filters and the
 * exact-number search live in the address (the dashboard links in with `?status=`), so a filtered
 * list can be shared and Back works. The server pages oldest change first; "Load more orders"
 * appends the next page by its cursor and shows an order that moved to a later page only once.
 * Never polls: it loads when the filters change and when "Refresh" is pressed.
 */
export function OrderTable() {
  const router = useRouter();
  const params = useSearchParams();
  const filters = filtersOf(new URLSearchParams(params.toString()));
  const key = queryOf(filters);
  // The answer carries the filters it was asked with: one for other filters is not shown.
  const [data, setData] = useState<{
    key: string;
    rows: StaffOrderRow[] | null;
    next: string | null;
    failed: ReadFailure | null;
  } | null>(null);
  const [busy, setBusy] = useState(false); // a refresh or "Load more" is under way
  const [searchError, setSearchError] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const latest = useRef(0);
  const box = useRef<HTMLInputElement>(null);

  const load = useCallback(
    (after?: string) => {
      const mine = ++latest.current; // an answer for a request no longer wanted is dropped
      void adminFetch<Page>(`/api/admin/orders${queryOf(filters, after)}`).then((res) => {
        if (mine !== latest.current) return;
        setBusy(false);
        setNow(Date.now());
        if (!res.ok) {
          setData((prev) => ({
            key,
            rows: after && prev?.key === key ? prev.rows : null,
            next: after && prev?.key === key ? prev.next : null,
            failed: res,
          }));
          return;
        }
        setData((prev) => {
          const earlier = after && prev?.key === key ? (prev.rows ?? []) : [];
          const seen = new Set(earlier.map((r) => r.number));
          const rows = [...earlier, ...res.data.rows.filter((r) => !seen.has(r.number))];
          return { key, rows, next: res.data.next, failed: null };
        });
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `filters` is derived from `key`
    [key],
  );

  useEffect(() => {
    load();
  }, [load]);

  const current = data?.key === key ? data : null;
  const rows = current?.rows ?? null;
  const next = current?.next ?? null;
  const failed = current?.failed ?? null;
  const loading = current === null || busy;

  const go = (f: Filters) => router.replace(`/admin/orders${queryOf(f)}`, { scroll: false });

  const search = (e: FormEvent) => {
    e.preventDefault();
    const typed = (box.current?.value ?? "").trim().toUpperCase();
    if (typed !== "" && !NUMBER_RE.test(typed)) {
      setSearchError(true);
      return;
    }
    setSearchError(false);
    go(typed ? { ...without(filters, "number"), number: typed } : without(filters, "number"));
  };

  const statuses = ["all", ...ORDER_STATUSES] as const;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{COPY.title}</h1>
          <p>{COPY.sub}</p>
        </div>
        <button
          type="button"
          className="btn"
          onClick={() => {
            setBusy(true);
            load();
          }}
          disabled={loading}
        >
          {COPY.refresh}
        </button>
      </div>
      <div className="toolbar">
        <div className="seg" role="group" aria-label={COPY.statusLabel}>
          {statuses.map((s) => {
            const on = s === "all" ? !filters.status : filters.status === s;
            return (
              <button
                key={s}
                type="button"
                aria-pressed={on}
                onClick={() => {
                  go(
                    s === "all"
                      ? without(filters, "status")
                      : { ...without(filters, "status"), status: s },
                  );
                }}
              >
                {COPY.statuses[s]}
              </button>
            );
          })}
        </div>
      </div>
      <div className="toolbar">
        <form className="order-search" onSubmit={search} noValidate>
          <div className="search">
            <svg className="icon sm" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <circle cx="11" cy="11" r="6.5" />
              <path d="M16 16l4.5 4.5" />
            </svg>
            <label className="sr-only" htmlFor="o-number">
              {COPY.searchLabel}
            </label>
            <input
              key={filters.number ?? ""}
              ref={box}
              id="o-number"
              name="number"
              className="input"
              type="search"
              autoComplete="off"
              placeholder={COPY.searchPlaceholder}
              defaultValue={filters.number ?? ""}
              aria-invalid={searchError || undefined}
              aria-describedby={searchError ? "o-number-err" : undefined}
            />
          </div>
          <button type="submit" className="btn">
            {COPY.searchButton}
          </button>
          {searchError && (
            <span className="order-search-err" id="o-number-err" role="alert">
              {COPY.searchInvalid}
            </span>
          )}
        </form>
        <div className="field">
          <label htmlFor="o-pay">{COPY.paymentLabel}</label>
          <select
            id="o-pay"
            className="select"
            value={filters.method ?? ""}
            onChange={(e) => {
              const rest = without(filters, "method");
              go(e.target.value ? { ...rest, method: e.target.value as Method } : rest);
            }}
          >
            <option value="">{COPY.paymentOptions.all}</option>
            <option value="prepaid">{COPY.paymentOptions.prepaid}</option>
            <option value="cod">{COPY.paymentOptions.cod}</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="o-queue">{COPY.queueLabel}</label>
          <select
            id="o-queue"
            className="select"
            value={filters.queue ?? ""}
            onChange={(e) => {
              const rest = without(filters, "queue");
              go(e.target.value ? { ...rest, queue: e.target.value as Queue } : rest);
            }}
          >
            <option value="">{COPY.queueOptions.all}</option>
            {QUEUES.map((q) => (
              <option key={q} value={q}>
                {COPY.queueOptions[q]}
              </option>
            ))}
          </select>
        </div>
      </div>
      {failed && (
        <div className="signout-error" role="alert">
          <span>{readFailureText(ADMIN_COPY.readFailure.subjects.orders, failed)}</span>
        </div>
      )}
      <TableScroll className="tbl-wrap" tabIndex={0} role="region" aria-label={COPY.tableLabel}>
        <table className="tbl" style={{ minWidth: "60rem" }}>
          <thead>
            <tr>
              <th scope="col">{COPY.cols.order}</th>
              <th scope="col">{COPY.cols.customer}</th>
              <th scope="col">{COPY.cols.items}</th>
              <th scope="col" className="r">
                {COPY.cols.total}
              </th>
              <th scope="col">{COPY.cols.payment}</th>
              <th scope="col">{COPY.cols.rx}</th>
              <th scope="col">{COPY.cols.status}</th>
              <th scope="col" className="r">
                {COPY.cols.age}
              </th>
            </tr>
          </thead>
          <tbody aria-busy={loading}>
            {rows?.map((o) => (
              <tr key={o.number} onClick={() => router.push(`/admin/orders/${o.number}`)}>
                <td>
                  <Link
                    className="id"
                    href={`/admin/orders/${o.number}`}
                    prefetch={false}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {o.number}
                  </Link>
                </td>
                <td>{o.customerName}</td>
                <td className="items-cell">{o.itemsLabel}</td>
                <td className="r">
                  <Rupees paise={o.payablePaise} />
                </td>
                <td>
                  <PayChip order={o} />
                </td>
                <td>
                  <RxChip status={o.rxStatus} />
                </td>
                <td>
                  <StatusChip status={o.status} />
                </td>
                <td className="r age">{formatAge(o.placedAt, now)}</td>
              </tr>
            ))}
            {rows?.length === 0 && (
              <tr>
                <td colSpan={8} className="empty">
                  <strong>{COPY.empty}</strong>
                  {COPY.emptyHint}
                </td>
              </tr>
            )}
            {rows === null && loading && (
              <tr>
                <td colSpan={8} className="empty">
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
              disabled={loading}
            >
              {COPY.more}
            </button>
          )}
        </div>
      </TableScroll>
    </>
  );
}
