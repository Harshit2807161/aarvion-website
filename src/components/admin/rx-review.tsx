"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatIstDay } from "@/components/rx/rx-page-copy";
import type { RxStaffView } from "@/server/admin/rx-queue";
import { packText } from "@/server/catalogue/pricing";
import { adminFetch } from "./admin-api";
import { readFailureText, type ReadFailure } from "./read-failure";
import { ADMIN_COPY } from "./admin-copy";
import { hasCap, useStaff } from "./admin-shell";
import { formatAge } from "./dashboard";
import { refundWords } from "./order-action-form";
import { DecisionForms, type DecisionResult } from "./rx-decision-form";
import { formatWhen } from "./format";
import { PickCell } from "./order-parts";
import { rxCode } from "./rx-queue";
import { RxViewer, type ViewerStatus } from "./rx-viewer";

const COPY = ADMIN_COPY.rx.review;
const CHIP = { pending: "warn", approved: "ok", rejected: "danger" } as const;

/**
 * One prescription for its reviewer (`/admin/prescriptions/[id]`): the file in the sandboxed
 * viewer beside the linked orders' items and the decision. The id comes from `useParams()`, so the
 * page is a leaf Suspense around this. Operations never get here: no request is made for them.
 */
export function RxReview() {
  const me = useStaff();
  const params = useParams<{ id?: string | string[] }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;
  if (!hasCap(me, "rx.read")) return <p className="empty">{ADMIN_COPY.rx.noAccess}</p>;
  if (!id) return <p role="alert">{COPY.notFound}</p>;
  // Keyed by id, so moving to another prescription starts from nothing (no old patient on screen).
  return <Review key={id} id={id} canDecide={hasCap(me, "rx.decide")} />;
}

type Loaded =
  | { state: "loading" }
  | { state: "notFound" }
  | { state: "failed"; failure: ReadFailure }
  | { state: "ready"; rx: RxStaffView; at: number };

function Review({ id, canDecide }: { id: string; canDecide: boolean }) {
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [done, setDone] = useState<DecisionResult | null>(null);
  const [stale, setStale] = useState(false);
  // A decision was answered (200 or 409) and the reload that shows its result has not returned:
  // the forms stay hidden, so nothing can be sent against the old status.
  const [settling, setSettling] = useState(false);
  const [viewerStatus, setViewerStatus] = useState<ViewerStatus>("loading");
  const turn = useRef(0);
  const settlingRef = useRef(false);
  const host = useRef<HTMLDivElement>(null);
  // Counts every outcome worth announcing (a decision, a 409, a failed reload after one), so the
  // focus moves again each time, even when `done` or `stale` did not change.
  const [pulse, setPulse] = useState(0);

  const load = useCallback(() => {
    const mine = ++turn.current;
    void adminFetch<RxStaffView>(`/api/admin/prescriptions/${encodeURIComponent(id)}`).then(
      (res) => {
        if (mine !== turn.current) return;
        setSettling(false);
        const afterDecision = settlingRef.current;
        settlingRef.current = false;
        if (!res.ok && afterDecision) setPulse((n) => n + 1);
        setLoaded(
          res.ok
            ? { state: "ready", rx: res.data, at: Date.now() }
            : res.status === 404
              ? { state: "notFound" }
              : { state: "failed", failure: res },
        );
      },
    );
  }, [id]);
  useEffect(() => load(), [load]);
  // The button that was pressed is gone with its form: focus goes to the status region, which
  // holds what happened, instead of dropping to the page.
  useEffect(() => {
    if (pulse > 0) host.current?.focus();
  }, [pulse]);

  // One live region for the page: what a decision did is announced when it is put here. It is
  // outside the loading and error states, so a slow or failed reload never takes the report away.
  const live = (
    <div ref={host} role="status" tabIndex={-1} className="decision-report-host">
      {stale && <p className="notice">{COPY.alreadyDecided}</p>}
      {done && <Report done={done} />}
    </div>
  );
  if (loaded.state === "loading")
    return (
      <>
        {live}
        <p role="status">{ADMIN_COPY.viewer.loading}</p>
      </>
    );
  if (loaded.state !== "ready") {
    return (
      <>
        {live}
        <div className="signout-error" role="alert">
          <span>
            {loaded.state === "notFound"
              ? COPY.notFound
              : readFailureText(ADMIN_COPY.readFailure.subjects.rx, loaded.failure)}
          </span>
          {loaded.state === "failed" && (
            <button type="button" className="btn sm" onClick={() => load()}>
              {ADMIN_COPY.rx.retry}
            </button>
          )}
        </div>
      </>
    );
  }

  const { rx, at } = loaded;
  const patient = rx.patientName;
  return (
    <>
      <div className="rv-head">
        <Link className="back" href="/admin/prescriptions" prefetch={false}>
          {COPY.back}
        </Link>
        <h1 className="mono">{rxCode(rx.id)}</h1>
        <span className={`chip ${CHIP[rx.status]}`}>{ADMIN_COPY.rx.status[rx.status]}</span>
        <span className="muted">
          {patient} · {COPY.uploaded(formatWhen(rx.uploadedAt))}
          {rx.status === "pending" && ` · ${COPY.waiting(formatAge(rx.uploadedAt, at))}`}
        </span>
      </div>
      <div className="rv-grid">
        <section className="viewer" aria-label={ADMIN_COPY.viewer.title}>
          <RxViewer rxId={rx.id} kind={rx.kind} pages={rx.pages} onStatus={setViewerStatus} />
          <p className="viewer-note">{COPY.viewerNote}</p>
        </section>
        <div className="stack">
          {live}
          <section className="panel" role="region" aria-label={COPY.itemsTitle}>
            <div className="panel-head">
              <h2>{COPY.itemsTitle}</h2>
              <span className="muted">{patient}</span>
            </div>
            <div className="panel-body items">
              {rx.orders.length === 0 && <p className="muted">{COPY.noOrders}</p>}
              {rx.orders.map((o) => (
                <div key={o.number}>
                  <p className="items-head">
                    <span className="id mono">{o.number}</span>
                    <span className="chip neutral">{COPY.orderStatus[o.status]}</span>
                  </p>
                  <table className="mini-tbl">
                    <thead>
                      <tr>
                        <th scope="col">{COPY.cols.medicine}</th>
                        <th scope="col">{COPY.cols.pack}</th>
                        <th scope="col">{COPY.cols.total}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {o.lines.map((l, i) => (
                        <tr key={i}>
                          <td>
                            <strong>{l.name}</strong>
                          </td>
                          <td>{packText(l.packLabel, l.stripsPerPack)}</td>
                          <td>
                            <PickCell line={l} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
          </section>
          <section className="panel decision" aria-labelledby="rx-decision-h">
            <div className="panel-head">
              <h2 id="rx-decision-h">{COPY.decisionTitle}</h2>
              <span className={`chip ${CHIP[rx.status]}`}>{ADMIN_COPY.rx.status[rx.status]}</span>
            </div>
            {rx.status !== "pending" && <Record rx={rx} />}
            {rx.status !== "rejected" &&
              (canDecide ? (
                !settling && (
                  <DecisionForms
                    rx={rx}
                    viewerStatus={viewerStatus}
                    onDecided={(r) => {
                      setDone(r);
                      setStale(false);
                      settlingRef.current = true;
                      setSettling(true);
                      setPulse((n) => n + 1);
                      load();
                    }}
                    onStale={() => {
                      setDone(null);
                      setStale(true);
                      settlingRef.current = true;
                      setSettling(true);
                      setPulse((n) => n + 1);
                      load();
                    }}
                  />
                )
              ) : (
                <p className="panel-body muted">{COPY.needsRegNo}</p>
              ))}
          </section>
        </div>
      </div>
    </>
  );
}

/** What the decision did to each linked order: moved, or left alone with the reason in words. */
function Report({ done }: { done: DecisionResult }) {
  const R = COPY.report;
  const { moved, untouched } = done.cascade;
  const why = (u: (typeof untouched)[number]) => {
    const w = R.why[u.why];
    return (typeof w === "string" ? w : w?.[u.status]) ?? R.fallback;
  };
  return (
    <section className="panel report" aria-labelledby="rx-report-h">
      <div className="panel-head">
        <h2 id="rx-report-h">{R.title}</h2>
      </div>
      <ul className="panel-body">
        {moved.map((m) => (
          <li key={m.number}>
            {m.to === "confirmed"
              ? R.confirmed(m.number)
              : m.to === "cancelled"
                ? R.cancelled(
                    m.number,
                    m.refund === "unpaid" ? R.unpaid : refundWords(m.refund ?? null),
                  )
                : m.to === "on_hold"
                  ? R.onHold(m.number)
                  : R.moved(m.number, COPY.orderStatus[m.to])}
          </li>
        ))}
        {untouched.map((u) => (
          <li key={u.number}>{R.untouched(u.number, why(u))}</li>
        ))}
        {moved.length === 0 && untouched.length === 0 && <li>{R.none}</li>}
      </ul>
    </section>
  );
}

/** The record of a decided prescription: who, when, and what they entered or said. */
function Record({ rx }: { rx: RxStaffView }) {
  const R = COPY.record;
  const r = rx.review;
  if (!r) return null;
  const reviewer = R.reviewer(
    r.byName,
    r.byRole ? ADMIN_COPY.roles[r.byRole] : null,
    r.pharmacistRegNo,
  );
  const day = (d: string | null) => (d ? formatIstDay(d) : "–");
  return (
    <div className="panel-body decided">
      {r.kind === "approved" ? (
        <dl className="kv">
          <dt>{R.doctor}</dt>
          <dd>{r.doctorName}</dd>
          <dt>{R.doctorRegNo}</dt>
          <dd>{r.doctorRegNo}</dd>
          <dt>{R.rxDate}</dt>
          <dd>{day(rx.rxDateDay)}</dd>
          <dt>{R.validUntil}</dt>
          <dd>{day(rx.validUntilDay)}</dd>
          <dt>{R.decidedBy}</dt>
          <dd>{reviewer}</dd>
          <dt>{R.checked}</dt>
          <dd>{R.checkedValue}</dd>
          <dt>{R.decided}</dt>
          <dd>{formatWhen(r.at)}</dd>
        </dl>
      ) : (
        <dl className="kv">
          <dt>{R.reason}</dt>
          <dd>
            {(COPY.reasons as Record<string, string>)[r.reason ?? "other"] ?? COPY.reasons.other}
            {r.revoked && ` (${R.revoked})`}
          </dd>
          <dt>{R.note}</dt>
          <dd>{r.note ?? R.noNote}</dd>
          <dt>{R.decided}</dt>
          <dd>{`${reviewer}, ${formatWhen(r.at)}`}</dd>
        </dl>
      )}
      {rx.expired && <p className="notice">{R.expired}</p>}
      {rx.status === "rejected" && <p className="muted">{R.final}</p>}
    </div>
  );
}
