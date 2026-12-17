"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Rupees } from "@/components/base/rupees";
import type { DashboardCounts, StaffOrderRow } from "@/server/admin/orders";
import type { StaffCap } from "@/server/admin/permissions";
import type { MismatchRow } from "@/server/admin/queues";
import type { StaffQueue } from "@/server/orders/orders";
import { adminFetch } from "./admin-api";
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
type Loaded<T> = { rows: T[] | null; failed: boolean; more: boolean; at: number; load: () => void };

/**
 * One list, read on mount and again after every action in its section. A newer read wins over an
 * older one still in flight; a failed read keeps the rows it had and says so. Never on a timer.
 */
function useList<T>(url: string | null): Loaded<T> {
  const [state, setState] = useState<Omit<Loaded<T>, "load">>({
    rows: null,
    failed: false,
    more: false,
    at: 0,
  });
  const latest = useRef(0);
  const load = useCallback(() => {
    if (!url) return;
    const mine = ++latest.current;
    void adminFetch<Page<T>>(url).then((res) => {
      if (mine !== latest.current) return;
      setState((prev) =>
        res.ok
          ? {
              rows: res.data.rows,
              failed: false,
              more: !!res.data.next || !!res.data.truncated,
              at: Date.now(),
            }
          : { ...prev, failed: true },
      );
    });
  }, [url]);
  useEffect(() => load(), [load]);
  return { ...state, load };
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
  const n = list.rows?.length;
  return (
    <section className="panel q-sec" id={id} aria-labelledby={`${id}-h`} tabIndex={-1}>
      <div className="panel-head">
        <h2 id={`${id}-h`}>{s.title}</h2>
        {n !== undefined && n > 0 && <span className="attn-n">{list.more ? `${n}+` : n}</span>}
      </div>
      <p className="q-hint">{s.hint}</p>
      {act && <SaidLine said={act.said} />}
      {list.failed && (
        <div className="signout-error q-fail" role="alert">
          <span>{COPY.loadFailed}</span>
          <button type="button" className="btn sm" onClick={list.load}>
            {ADMIN_COPY.retry}
          </button>
        </div>
      )}
      {list.rows?.length === 0 && <p className="empty">{COPY.empty}</p>}
      {!!list.rows?.length && (
        <div
          className="tbl-wrap flush"
          tabIndex={0}
          role="region"
          aria-label={`${s.title}, scrollable`}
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
        </div>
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
  const list = useList<StaffOrderRow>(`/api/admin/orders?queue=${QUEUE_OF[id]}`);
  const act = useAct(list.load);
  const canAct = hasCap(me, ACT_CAP[id]);
  const cols = [
    C.order,
    C.customer,
    C.payment,
    id === "refundsBlocked" ? C.reason : id === "rxLapsed" ? C.rx : C.status,
    C.waiting,
  ];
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
          <td>
            <OrderLink number={r.number} />
          </td>
          <td className="clip">{r.customerName}</td>
          <td>
            <PayChip order={r} />{" "}
            <span className="muted">
              <Rupees paise={r.payablePaise} />
            </span>
          </td>
          <td>{detail(id, r)}</td>
          <td className="age">{formatAge(r.updatedAt, list.at)}</td>
          {canAct && <td className="q-act">{actions(id, r, act)}</td>}
        </tr>
      ))}
    </Section>
  );
}

/** Open payment mismatches (`queues.act` only: the list route refuses everyone else). */
function Mismatches({ me }: { me: StaffMe }) {
  const list = useList<Omit<MismatchRow, "at"> & { at: string }>("/api/admin/queues/mismatches");
  const act = useAct(list.load);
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
          <td>
            <OrderLink number={r.orderNumber} />
          </td>
          <td>
            <span className="id">{r.paymentId}</span>
          </td>
          <td>{COPY.mismatchReasons[r.reason]}</td>
          <td>
            <Rupees paise={r.amountPaise} /> / <Rupees paise={r.expectedPaise} />
          </td>
          <td className="age">{formatAge(r.at, list.at)}</td>
          <td className="q-act">
            <MismatchResolve row={r} isAdmin={me.role === "admin"} act={act} />
          </td>
        </tr>
      ))}
    </Section>
  );
}

/**
 * Failed customer messages: only their count here (the dashboard's `deadNotifications`) and a link
 * to `/admin/notifications`, where staff read and resend them (D21).
 */
function DeadMessages() {
  const [count, setCount] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    void adminFetch<DashboardCounts>("/api/admin/dashboard").then((res) => {
      setFailed(!res.ok);
      if (res.ok) setCount(res.data.queues.deadNotifications);
    });
  }, []);
  useEffect(() => load(), [load]);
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
          <span>{COPY.loadFailed}</span>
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
 * every action asks first where it changes money or an order, sends the row's `rev`, sends one
 * request at a time, says the server's answer in words and reloads its section. Staff without the
 * capability of a section's route see its rows and no buttons.
 */
export function Queues() {
  const me = useStaff();
  const canQueues = hasCap(me, "queues.act");
  // The sections exist from the first render, so a "#refundsBlocked" link can land on its section.
  useEffect(() => {
    const target = document.getElementById(decodeURIComponent(window.location.hash.slice(1)));
    if (target?.classList.contains("q-sec")) target.scrollIntoView();
  }, []);
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{COPY.title}</h1>
          <p>{COPY.sub}</p>
        </div>
      </div>
      {!canQueues && <p className="why q-view">{COPY.viewOnly}</p>}
      <div className="stack">
        {QUEUE_KEYS.map((k) =>
          k === "mismatches" ? (
            canQueues && <Mismatches key={k} me={me} />
          ) : k === "deadNotifications" ? (
            <DeadMessages key={k} />
          ) : (
            <OrderQueue key={k} id={k} me={me} />
          ),
        )}
      </div>
    </>
  );
}
