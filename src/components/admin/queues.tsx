"use client";

import Link from "next/link";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Rupees } from "@/components/base/rupees";
import type { DashboardCounts, StaffOrderRow } from "@/server/admin/orders";
import type { StaffCap } from "@/server/admin/permissions";
import type { MismatchRow } from "@/server/admin/queues";
import type { StaffQueue } from "@/server/orders/orders";
import { TableScroll } from "./table-scroll";
import { adminFetch } from "./admin-api";
import { readFailureText, type ReadFailure } from "./read-failure";
import { ADMIN_COPY } from "./admin-copy";
import { hasCap, useStaff, type StaffMe } from "./admin-shell";
import { formatAge, QUEUE_KEYS } from "./dashboard";
import { MismatchResolve } from "./mismatch-resolve";
import { PayChip, RxChip, StatusChip } from "./order-parts";
import {
  CheckBlockedActions,
  RefundBlockedActions,
  ReturnDecision,
  SaidLine,
  SimpleAction,
  useAct,
  type Act,
} from "./queue-actions";

const COPY = ADMIN_COPY.queues;
type Key = (typeof QUEUE_KEYS)[number];

type Page<T> = { rows: T[]; next?: string | null; truncated?: boolean };
type Loaded<T> = {
  rows: T[] | null;
  failed: ReadFailure | null;
  more: boolean;
  at: number;
  load: () => void;
};

/**
 * What the page shares with its sections: `round` counts the actions so far (every list and the
 * counts are read again after each, since a move can take an order from one queue to another),
 * `acted` starts the next round, `counts` are the dashboard's exact counts (null until read, or
 * after a failed read) and `settled` reports a section's first read, so the page can land on the
 * address's section once the lists above it have their height.
 */
type Shared = {
  round: number;
  acted: () => void;
  counts: DashboardCounts["queues"] | null;
  countsFailed: ReadFailure | null;
  reloadCounts: () => void;
  settled: (id: Key) => void;
};
const SharedCtx = createContext<Shared | null>(null);
function useShared(): Shared {
  const v = useContext(SharedCtx);
  if (!v) throw new Error("A queue section renders inside Queues");
  return v;
}

/**
 * One list, read on mount and again after every action on the page. A newer read wins over an
 * older one still in flight; a failed read keeps the rows it had and says so. Never on a timer.
 */
function useList<T>(id: Key, url: string): Loaded<T> {
  const { round, settled } = useShared();
  const [state, setState] = useState<Omit<Loaded<T>, "load">>({
    rows: null,
    failed: null,
    more: false,
    at: 0,
  });
  const latest = useRef(0);
  const load = useCallback(() => {
    const mine = ++latest.current;
    void adminFetch<Page<T>>(url).then((res) => {
      if (mine !== latest.current) return;
      setState((prev) =>
        res.ok
          ? {
              rows: res.data.rows,
              failed: null,
              more: !!res.data.next || !!res.data.truncated,
              at: Date.now(),
            }
          : { ...prev, failed: res },
      );
      settled(id);
    });
  }, [url, id, settled]);
  useEffect(() => load(), [load, round]);
  return { ...state, load };
}

const PHONE = "(max-width: 560px)"; // the width below which admin.css turns queue rows into cards
const subscribePhone = (on: () => void) => {
  const mq = window.matchMedia?.(PHONE);
  mq?.addEventListener("change", on);
  return () => mq?.removeEventListener("change", on);
};
/** Whether the queue rows are cards (a phone): `admin.css`'s breakpoint, read in the browser. */
function usePhone(): boolean {
  return useSyncExternalStore(
    subscribePhone,
    () => window.matchMedia?.(PHONE).matches ?? false,
    () => false,
  );
}

/** A queue section: its id is the dashboard's count key, so "Needs attention" lands on it. */
function Section({
  id,
  list,
  act,
  cols,
  more,
  children,
}: {
  id: Key;
  list: Loaded<unknown>;
  act: Act | null;
  cols: string[];
  more?: ReactNode;
  children: ReactNode;
}) {
  const s = COPY.sections[id];
  const phone = usePhone();
  // The dashboard's exact count; until it is read, the rows this page holds.
  const exact = useShared().counts?.[id];
  const n = exact ?? list.rows?.length;
  return (
    <section className="panel q-sec" id={id} aria-labelledby={`${id}-h`} tabIndex={-1}>
      <div className="panel-head">
        <h2 id={`${id}-h`}>{s.title}</h2>
        {n !== undefined && n > 0 && (
          <span className="attn-n">{exact === undefined && list.more ? `${n}+` : n}</span>
        )}
      </div>
      <p className="q-hint">{s.hint}</p>
      {act && <SaidLine said={act.said} />}
      {list.failed && (
        <div className="signout-error q-fail" role="alert">
          <span>{readFailureText(ADMIN_COPY.readFailure.subjects.queue, list.failed)}</span>
          <button type="button" className="btn sm" onClick={list.load}>
            {ADMIN_COPY.retry}
          </button>
        </div>
      )}
      {list.rows?.length === 0 && <p className="empty">{COPY.empty}</p>}
      {!!list.rows?.length && (
        <TableScroll
          className="tbl-wrap flush"
          // On a phone the rows are cards and nothing scrolls: no extra tab stop or region.
          {...(phone
            ? {}
            : { tabIndex: 0, role: "region", "aria-label": `${s.title}, scrollable` })}
        >
          <table className="tbl narrow q-tbl" aria-busy={act?.busy || undefined}>
            <thead>
              <tr>
                {cols.map((c) => (
                  <th key={c} scope="col">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>{children}</tbody>
          </table>
        </TableScroll>
      )}
      {list.more && <p className="q-more">{more ?? COPY.more}</p>}
    </section>
  );
}

const C = COPY.cols;
const OrderLink = ({ number }: { number: string }) => (
  <Link className="id" href={`/admin/orders/${number}`} prefetch={false}>
    {number}
  </Link>
);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

type OrderQueueKey = Exclude<Key, "mismatches" | "deadNotifications">;
const QUEUE_OF: Record<OrderQueueKey, StaffQueue> = {
  checkBlocked: "check_blocked",
  refundsBlocked: "refund_blocked",
  codToCollect: "cod_to_collect",
  returnsOpen: "return_open",
  returnsCashDue: "returns_cash_due",
  rxLapsed: "rx_lapsed",
};
/** Who may act in each order queue: the capability of the route its buttons call. */
const ACT_CAP: Record<OrderQueueKey, StaffCap> = {
  checkBlocked: "queues.act",
  refundsBlocked: "queues.act",
  codToCollect: "orders.act",
  returnsOpen: "returns.act",
  returnsCashDue: "returns.act",
  rxLapsed: "orders.act",
};

/** The middle column of each order queue: what makes this order need a person. */
function detail(id: OrderQueueKey, r: StaffOrderRow): ReactNode {
  if (id === "refundsBlocked" && r.flags.refundBlocked) {
    return cap(ADMIN_COPY.orders.blockReasons[r.flags.refundBlocked]);
  }
  if (id === "rxLapsed") return <RxChip status={r.rxStatus} />;
  return <StatusChip status={r.status} />;
}

function actions(id: OrderQueueKey, r: StaffOrderRow, act: Act): ReactNode {
  switch (id) {
    case "checkBlocked":
      return <CheckBlockedActions row={r} act={act} />;
    case "refundsBlocked":
      return <RefundBlockedActions row={r} act={act} />;
    case "returnsOpen":
      return <ReturnDecision row={r} act={act} />;
    case "codToCollect":
      return <SimpleAction row={r} act={act} kind="codCollected" />;
    case "returnsCashDue":
      return <SimpleAction row={r} act={act} kind="settle" />;
    case "rxLapsed":
      return <SimpleAction row={r} act={act} kind="hold" />;
  }
}

/** An order queue (`GET /api/admin/orders?queue=…`, the oldest change first, one page of 50). */
function OrderQueue({ id, me }: { id: OrderQueueKey; me: StaffMe }) {
  const list = useList<StaffOrderRow>(id, `/api/admin/orders?queue=${QUEUE_OF[id]}`);
  const act = useAct(useShared().acted);
  const canAct = hasCap(me, ACT_CAP[id]);
  const middle = id === "refundsBlocked" ? C.reason : id === "rxLapsed" ? C.rx : C.status;
  const cols = [C.order, C.customer, C.payment, middle, C.waiting];
  const more = (
    <Link href={`/admin/orders?queue=${QUEUE_OF[id]}`} prefetch={false}>
      {COPY.seeAll}
    </Link>
  );
  return (
    <Section
      id={id}
      list={list}
      act={canAct ? act : null}
      cols={canAct ? [...cols, C.action] : cols}
      more={more}
    >
      {list.rows?.map((r) => (
        <tr key={`${r.number}:${r.rev}`}>
          <td data-label={C.order}>
            <OrderLink number={r.number} />
          </td>
          <td data-label={C.customer} className="clip">
            {r.customerName}
          </td>
          <td data-label={C.payment}>
            <PayChip order={r} />{" "}
            <span className="muted">
              <Rupees paise={r.payablePaise} />
            </span>
          </td>
          <td data-label={middle}>{detail(id, r)}</td>
          <td data-label={C.waiting} className="age">
            {formatAge(r.updatedAt, list.at)}
          </td>
          {canAct && (
            <td data-label={C.action} className="q-act">
              {actions(id, r, act)}
            </td>
          )}
        </tr>
      ))}
    </Section>
  );
}

/** Open payment mismatches (`queues.act` only: the list route refuses everyone else). */
function Mismatches({ me }: { me: StaffMe }) {
  const list = useList<Omit<MismatchRow, "at"> & { at: string }>(
    "mismatches",
    "/api/admin/queues/mismatches",
  );
  const act = useAct(useShared().acted);
  return (
    <Section
      id="mismatches"
      list={list}
      act={act}
      cols={[C.order, C.paymentId, C.reason, C.amounts, C.waiting, C.action]}
      more={COPY.truncated}
    >
      {list.rows?.map((r) => (
        <tr key={`${r.orderId}:${r.paymentId}`}>
          <td data-label={C.order}>
            <OrderLink number={r.orderNumber} />
          </td>
          <td data-label={C.paymentId}>
            <span className="id">{r.paymentId}</span>
          </td>
          <td data-label={C.reason}>{COPY.mismatchReasons[r.reason]}</td>
          <td data-label={C.amounts}>
            <Rupees paise={r.amountPaise} /> / <Rupees paise={r.expectedPaise} />
          </td>
          <td data-label={C.waiting} className="age">
            {formatAge(r.at, list.at)}
          </td>
          <td data-label={C.action} className="q-act">
            <MismatchResolve row={r} isAdmin={me.role === "admin"} act={act} />
          </td>
        </tr>
      ))}
    </Section>
  );
}

/**
 * Failed customer messages: only their count here (the dashboard's `deadNotifications`) and a link
 * to `/admin/notifications`, where staff read and resend them (D21). The count is the page's shared
 * read of the dashboard counts.
 */
function DeadMessages() {
  const { counts, countsFailed, reloadCounts } = useShared();
  const count = counts?.deadNotifications ?? null;
  const failed = countsFailed;
  const load = reloadCounts;
  const s = COPY.sections.deadNotifications;
  return (
    <section
      className="panel q-sec"
      id="deadNotifications"
      aria-labelledby="deadNotifications-h"
      tabIndex={-1}
    >
      <div className="panel-head">
        <h2 id="deadNotifications-h">{s.title}</h2>
        {!!count && <span className="attn-n">{count}</span>}
      </div>
      <p className="q-hint">{s.hint}</p>
      {failed && (
        <div className="signout-error" role="alert">
          <span>{readFailureText(ADMIN_COPY.readFailure.subjects.queue, failed)}</span>
          <button type="button" className="btn sm" onClick={load}>
            {ADMIN_COPY.retry}
          </button>
        </div>
      )}
      {count === 0 && <p className="empty">{COPY.empty}</p>}
      {!!count && (
        <p className="q-more">
          <Link className="btn sm" href="/admin/notifications" prefetch={false}>
            {COPY.seeMessages}
          </Link>
        </p>
      )}
    </section>
  );
}

/**
 * The staff queues (`/admin/queues`): one section per count on the dashboard's "Needs attention",
 * under the same id (`#checkBlocked` …). Each section reads its own list and acts on its own rows:
 * every action that moves money or an order asks first, sends the row's `rev`, sends one request at
 * a time and says the server's answer in its section. After any action every list and the counts
 * are read again (an approved COD return moves to the cash-back queue; a recheck can add a
 * mismatch). Once every section has its first answer, the page scrolls to and focuses the
 * address's section. Staff without the capability of a section's route see its rows and no
 * buttons.
 */
export function Queues() {
  const me = useStaff();
  const canQueues = hasCap(me, "queues.act");
  const keys = QUEUE_KEYS.filter((k) => k !== "mismatches" || canQueues);
  const [round, setRound] = useState(0);
  const acted = useCallback(() => setRound((r) => r + 1), []);
  // Land on the address's section once, after every section's first answer: before that, the
  // lists above it have no height yet and the scroll would stop short.
  const pending = useRef(new Set<Key>(keys));
  const landed = useRef(false);
  // A slow list can finish long after the page opened: once the user has scrolled, clicked or
  // typed, the page stays where they put it.
  const moved = useRef(false);
  useEffect(() => {
    const mark = () => {
      moved.current = true;
    };
    const events = ["wheel", "pointerdown", "keydown", "touchmove"] as const;
    for (const e of events) window.addEventListener(e, mark, { passive: true });
    return () => {
      for (const e of events) window.removeEventListener(e, mark);
    };
  }, []);
  const settled = useCallback((id: Key) => {
    pending.current.delete(id);
    if (landed.current || pending.current.size > 0) return;
    landed.current = true;
    if (moved.current) return;
    const target = document.getElementById(decodeURIComponent(window.location.hash.slice(1)));
    if (target?.classList.contains("q-sec")) {
      target.scrollIntoView();
      target.focus({ preventScroll: true });
    }
  }, []);

  const [counts, setCounts] = useState<DashboardCounts["queues"] | null>(null);
  const [countsFailed, setCountsFailed] = useState<ReadFailure | null>(null);
  const countsLatest = useRef(0);
  const reloadCounts = useCallback(() => {
    const mine = ++countsLatest.current;
    void adminFetch<DashboardCounts>("/api/admin/dashboard").then((res) => {
      if (mine !== countsLatest.current) return;
      setCountsFailed(res.ok ? null : res);
      if (res.ok) setCounts(res.data.queues);
      settled("deadNotifications");
    });
  }, [settled]);
  useEffect(() => reloadCounts(), [reloadCounts, round]);

  const shared: Shared = { round, acted, counts, countsFailed, reloadCounts, settled };
  return (
    <SharedCtx.Provider value={shared}>
      <div className="page-head">
        <div>
          <h1>{COPY.title}</h1>
          <p>{COPY.sub}</p>
        </div>
      </div>
      {!canQueues && <p className="why q-view">{COPY.viewOnly}</p>}
      <div className="stack">
        {keys.map((k) =>
          k === "mismatches" ? (
            <Mismatches key={k} me={me} />
          ) : k === "deadNotifications" ? (
            <DeadMessages key={k} />
          ) : (
            <OrderQueue key={k} id={k} me={me} />
          ),
        )}
      </div>
    </SharedCtx.Provider>
  );
}
