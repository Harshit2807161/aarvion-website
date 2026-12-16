"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatIstDay } from "@/components/rx/rx-page-copy";
import type { RxStaffView } from "@/server/admin/rx-queue";
import { adminFetch } from "./admin-api";
import { ADMIN_COPY } from "./admin-copy";
import { hasCap, useStaff } from "./admin-shell";
import { formatAge } from "./dashboard";
import { formatWhen, rxCode } from "./rx-queue";
import { RxViewer } from "./rx-viewer";

const COPY = ADMIN_COPY.rx.review;
const CHIP = { pending: "warn", approved: "ok", rejected: "danger" } as const;

/**
 * One prescription for the pharmacist (`/admin/prescriptions/[id]`): the file in the sandboxed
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
  return <Review key={id} id={id} />;
}

type Loaded =
  | { state: "loading" }
  | { state: "failed" | "notFound" }
  | { state: "ready"; rx: RxStaffView; at: number };

function Review({ id }: { id: string }) {
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const turn = useRef(0);

  const load = useCallback(() => {
    const mine = ++turn.current;
    void adminFetch<RxStaffView>(`/api/admin/prescriptions/${encodeURIComponent(id)}`).then(
      (res) => {
        if (mine !== turn.current) return;
        setLoaded(
          res.ok
            ? { state: "ready", rx: res.data, at: Date.now() }
            : { state: res.status === 404 ? "notFound" : "failed" },
        );
      },
    );
  }, [id]);
  useEffect(() => load(), [load]);

  if (loaded.state === "loading") return <p role="status">{ADMIN_COPY.viewer.loading}</p>;
  if (loaded.state !== "ready") {
    return (
      <div className="signout-error" role="alert">
        <span>{loaded.state === "notFound" ? COPY.notFound : COPY.loadFailed}</span>
        {loaded.state === "failed" && (
          <button type="button" className="btn sm" onClick={() => load()}>
            {ADMIN_COPY.rx.retry}
          </button>
        )}
      </div>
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
          <RxViewer rxId={rx.id} kind={rx.kind} pages={rx.pages} />
          <p className="viewer-note">{COPY.viewerNote}</p>
        </section>
        <div className="stack">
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
                        <th scope="col" className="r">
                          {COPY.cols.qty}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {o.lines.map((l, i) => (
                        <tr key={i}>
                          <td>
                            <strong>{l.name}</strong>
                          </td>
                          <td>{l.packLabel}</td>
                          <td className="r">{l.qty}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
          </section>
          {rx.status !== "pending" && (
            <section className="panel decision" aria-labelledby="rx-decision-h">
              <div className="panel-head">
                <h2 id="rx-decision-h">{COPY.decisionTitle}</h2>
                <span className={`chip ${CHIP[rx.status]}`}>{ADMIN_COPY.rx.status[rx.status]}</span>
              </div>
              <Record rx={rx} />
            </section>
          )}
        </div>
      </div>
    </>
  );
}

/** The record of a decided prescription: who, when, and what they entered or said. */
function Record({ rx }: { rx: RxStaffView }) {
  const R = COPY.record;
  const r = rx.review;
  if (!r) return null;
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
          <dt>{R.pharmacist}</dt>
          <dd>{R.regNo(r.byName, r.pharmacistRegNo)}</dd>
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
          <dd>{`${R.regNo(r.byName, r.pharmacistRegNo)}, ${formatWhen(r.at)}`}</dd>
        </dl>
      )}
      {rx.expired && <p className="notice">{R.expired}</p>}
      {rx.status === "rejected" && <p className="muted">{R.final}</p>}
    </div>
  );
}
