"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Rupees } from "@/components/base/rupees";
import { packText } from "@/server/catalogue/pricing";
import { stripsOf } from "@/server/orders/rules";
import { formatIstStamp } from "@/components/orders/order-time";
import type { StaffOrderView } from "@/server/admin/orders";
import { adminFetch } from "./admin-api";
import { ADMIN_COPY } from "./admin-copy";
import { hasCap, useStaff } from "./admin-shell";
import { NotificationsPanel } from "./notifications-panel";
import { OrderActionForm, type ActionResult } from "./order-action-form";
import { PayChip, PickCell, RxChip, StatusChip } from "./order-parts";
import { CheckBlockedActions, RefundBlockedActions, useAct } from "./queue-actions";
import { ReturnForm } from "./return-form";

const COPY = ADMIN_COPY.orders;
const noReload = () => {};

/** A code in words: the known ones from the copy, any other made readable ("some_code" to "Some code"). */
function words(map: Record<string, string>, code: string): string {
  if (Object.hasOwn(map, code)) return map[code]!;
  const s = code.replaceAll("_", " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

type Step = { key: string; label: string; at: string; meta: string; tone: "done" | "bad" };

/** Placed, then one step per status change, with who made it and why. */
function stepsOf(o: StaffOrderView): Step[] {
  const first: Step = {
    key: "start",
    label: COPY.orderPlaced,
    at: o.placedAt,
    meta: o.method === "cod" ? COPY.cod : COPY.online,
    tone: "done",
  };
  const rest = o.history.map((h, i): Step => {
    const who = COPY.actors[h.by];
    return {
      key: `h${i}`,
      label: COPY.steps[h.to],
      at: h.at,
      meta: h.reason ? `${who} · ${words(COPY.reasons, h.reason)}` : who,
      tone: h.to === "on_hold" || h.to === "cancelled" ? "bad" : "done",
    };
  });
  return [first, ...rest];
}

/** The refund of this order in words, or null when no refund is involved. */
function refundState(o: StaffOrderView): string | null {
  const refund = o.payment.refund;
  if (refund?.blocked) {
    return `${COPY.refundWords.blocked}: ${COPY.blockReasons[refund.blocked]}`;
  }
  if (o.payment.status === "refunded" || refund?.processedAt) return COPY.refundWords.processed;
  if (refund?.requestedAt) return COPY.refundWords.requested;
  if (o.payment.status === "refund_pending") {
    return o.status === "on_hold" ? COPY.refundWords.waiting : COPY.refundWords.retry;
  }
  return null;
}

/**
 * One order for staff (`/admin/orders/[number]`): the history in words, the items and totals, the
 * payment (with the refund state and what is blocked), the address, the shipment, the
 * cancellation and the actions the server lists for it (`order.actions`; a role that may not act
 * sees none). The detail read is audited by the server, so this reads it once on load and again
 * after each action or conflict, never on a timer. A conflict (409) shows the server's reason
 * and shows the order as it now is. A blocked payment check or refund offers its queue actions
 * (`queues.act`, D19); a delivered order with no return offers "Open a return" (`returns.act`,
 * D19), which waits for a reload like the action forms.
 */
export function OrderDetail({
  number,
  smsOffered = true,
}: {
  number: string;
  /** False while SMS is off (the page reads it): the ship form then promises email only. */
  smsOffered?: boolean;
}) {
  const me = useStaff();
  const canAct = hasCap(me, "orders.act");
  const [order, setOrder] = useState<StaffOrderView | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "missing" | "failed">("loading");
  const [notice, setNotice] = useState<ActionResult | null>(null);
  // After an action the order on screen is out of date until it is read again: its rev would be
  // refused, so the action forms wait for the reload (and for a retry when it fails).
  const [sync, setSync] = useState<"idle" | "reloading" | "failed">("idle");
  // The status of the failed read: no answer (0) blames the connection, a server error does not.
  const [failedStatus, setFailedStatus] = useState(0);
  const [failedCode, setFailedCode] = useState("");
  const alertRef = useRef<HTMLDivElement>(null);
  const retried = useRef(false);
  const latest = useRef(0);
  // After an action's reload, focus goes to its result: the clicked button is gone by then.
  const noticeRef = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);

  const load = useCallback(
    (quiet = false) => {
      const mine = ++latest.current;
      void adminFetch<{ order: StaffOrderView }>(
        `/api/admin/orders/${encodeURIComponent(number)}`,
      ).then((res) => {
        if (mine !== latest.current) return;
        if (res.ok) {
          setOrder(res.data.order);
          setState("ready");
          setSync("idle");
          retried.current = false;
        } else if (res.status === 404) {
          setOrder(null);
          setState("missing");
        } else if (quiet) {
          setFailedStatus(res.status);
          setFailedCode(res.error);
          setSync("failed");
        } else {
          setFailedStatus(res.status);
          setFailedCode(res.error);
          setState("failed");
        }
      });
    },
    [number],
  );

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (sync === "idle" && refocus.current) {
      refocus.current = false;
      noticeRef.current?.focus({ preventScroll: true });
    }
  }, [sync, order]);

  // What went wrong decides the words: no answer is the connection, a server error is ours, a
  // rate limit says wait, and a refusal (any other 4xx) names its code. After an action a failed
  // read is worded as a read, with "saved" only when the action succeeded; it never reads as the
  // action having failed.
  const code = /^[a-z_]{1,40}$/.test(failedCode) ? failedCode : "unknown";
  const saved = notice?.kind === "ok" ? ` ${COPY.readAgain.saved}` : "";
  const readAgainText =
    (failedStatus >= 500
      ? COPY.readAgain.server
      : failedStatus === 429
        ? COPY.readAgain.rateLimited
        : failedStatus >= 400
          ? COPY.readAgain.refused(code)
          : COPY.readAgain.network) + saved;
  const firstLoadText =
    failedStatus >= 500
      ? COPY.loadServer
      : failedStatus === 429
        ? COPY.readAgain.rateLimited
        : failedStatus >= 400
          ? COPY.loadRefused(code)
          : COPY.detailLoadFailed;

  useEffect(() => {
    if (sync === "failed" && retried.current) alertRef.current?.focus({ preventScroll: true });
  }, [sync, failedStatus, failedCode]);

  const done = (r: ActionResult) => {
    setNotice(r);
    retried.current = false;
    if (r.reload) {
      refocus.current = true;
      setSync("reloading");
      load(true);
    }
  };
  // The blocked-payment actions (D19) report like the order actions: the answer is the page's
  // notice, which outlives the reload that unblocks the order, and the order is read again
  // quietly (a failed read has its own alert, with "saved" after a success).
  const act = useAct(noReload, (said, reload) => done({ ...said, reload }));
  // While the order is read again its rev is out of date: the buttons wait, as the forms do.
  const held = { ...act, busy: act.busy || sync !== "idle" };
  // A return-form refusal waiting to learn whether the reload keeps the form on screen.
  const returnRefusal = useRef<ActionResult | null>(null);
  useEffect(() => {
    if (!returnRefusal.current || sync === "reloading") return;
    if (order?.return) setNotice(returnRefusal.current);
    returnRefusal.current = null;
  }, [order, sync]);

  if (state === "missing" || state === "failed" || !order) {
    return (
      <>
        <div className="page-head">
          <div>
            <h1>{number}</h1>
          </div>
          <Link className="btn" href="/admin/orders" prefetch={false}>
            {COPY.back}
          </Link>
        </div>
        {state === "loading" ? (
          <p className="muted" role="status">
            {COPY.working}
          </p>
        ) : state === "missing" ? (
          <p className="empty">{COPY.notFound}</p>
        ) : (
          <div className="signout-error" role="alert">
            <span>{firstLoadText}</span>
            <button type="button" className="btn sm" onClick={() => load()}>
              {ADMIN_COPY.retry}
            </button>
          </div>
        )}
      </>
    );
  }

  const steps = stepsOf(order);
  const refund = refundState(order);
  const blocked = !!order.payment.refund?.blocked || order.payment.checkBlocked;
  const url = order.shipment?.trackingUrl;
  // A blocked unpaid order is cancelled only by Cancel unpaid, which asks Razorpay first (the
  // server does not offer the plain cancel and refuses it, `use_cancel_unpaid`).
  const plainActions = order.payment.checkBlocked
    ? { ...order, actions: order.actions.filter((a) => a !== "cancel") }
    : order;
  const deliveredAt =
    order.status === "delivered"
      ? (order.history.findLast((h) => h.to === "delivered")?.at ?? null)
      : null;
  const addr = order.address;
  // The reason this order is on hold (the last step into on_hold), and whether cancelling it refunds.
  const heldBy = order.history.findLast((h) => h.to === "on_hold")?.reason;
  const holdWhy = heldBy ? words(COPY.reasons, heldBy) : null;
  const willRefund =
    order.payment.method === "prepaid" &&
    (order.payment.status === "paid" || order.payment.status === "refund_pending");

  return (
    <>
      <div className="page-head">
        <div>
          <h1>
            <span className="id">{order.number}</span> <StatusChip status={order.status} />
          </h1>
          <p>
            {order.customerName}, {COPY.placedOn(formatIstStamp(order.placedAt))}
          </p>
        </div>
        <Link className="btn" href="/admin/orders" prefetch={false}>
          {COPY.back}
        </Link>
      </div>
      {sync === "failed" && (
        <div className="signout-error" role="alert" ref={alertRef} tabIndex={-1}>
          <span>{readAgainText}</span>
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              refocus.current = true;
              retried.current = true;
              setSync("reloading");
              load(true);
            }}
          >
            {ADMIN_COPY.retry}
          </button>
        </div>
      )}
      {notice && (
        <div
          ref={noticeRef}
          tabIndex={-1}
          className={notice.kind === "error" ? "signout-error" : "notice-ok"}
          role={notice.kind === "error" ? "alert" : "status"}
        >
          <span>{notice.text}</span>
        </div>
      )}
      <div className="dash-grid">
        <div className="stack">
          {canAct ? (
            <section className="actions-box" aria-labelledby="nx-h">
              <h2 id="nx-h">{COPY.nextSteps}</h2>
              {sync !== "idle" ? (
                <p className="why">{sync === "reloading" ? COPY.reloading : COPY.reloadFailed}</p>
              ) : plainActions.actions.length === 0 ? (
                <p className="why">{COPY.noActions}</p>
              ) : (
                <OrderActionForm
                  key={order.rev}
                  order={plainActions}
                  onResult={done}
                  smsOffered={smsOffered}
                />
              )}
            </section>
          ) : (
            <p className="why">{COPY.needRole}</p>
          )}
          {order.status === "on_hold" && (
            <p className="why">
              {holdWhy && `${COPY.heldFor(holdWhy)} `}
              {order.holdAutoCancelAt &&
                COPY.holdEnds(formatIstStamp(order.holdAutoCancelAt), willRefund)}
            </p>
          )}
          <section className="panel" aria-labelledby="h-tl">
            <div className="panel-head">
              <h2 id="h-tl">{COPY.timelineTitle}</h2>
            </div>
            <div className="panel-body">
              <ol className="timeline" aria-label={COPY.historyLabel}>
                {steps.map((s, i) => (
                  <li
                    key={s.key}
                    className={i === steps.length - 1 && s.tone === "done" ? "now" : s.tone}
                    aria-current={i === steps.length - 1 ? "step" : undefined}
                  >
                    <span className="dot" aria-hidden="true" />
                    <span className="step">
                      {s.label}
                      <span className="meta">{s.meta}</span>
                    </span>
                    <time dateTime={s.at}>{formatIstStamp(s.at)}</time>
                  </li>
                ))}
              </ol>
            </div>
          </section>
          <section className="panel" aria-labelledby="h-items">
            <div className="panel-head">
              <h2 id="h-items">{COPY.itemsTitle}</h2>
            </div>
            <div className="panel-body">
              <table className="mini-tbl order-items">
                <thead>
                  <tr>
                    <th scope="col">{COPY.cols2.medicine}</th>
                    <th scope="col">{COPY.cols2.pick}</th>
                    <th scope="col" className="r">
                      {COPY.cols2.amount}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {order.lines.map((l) => (
                    <tr key={l.slug}>
                      <td>
                        <strong>{l.name}</strong>
                        <span className="muted" style={{ display: "block", fontSize: "0.75rem" }}>
                          {packText(l.packLabel, stripsOf(l))} · MRP <Rupees paise={l.mrpPaise} />,
                          price <Rupees paise={l.unitPaise} />
                        </span>
                      </td>
                      <td>
                        <PickCell line={l} />
                      </td>
                      <td className="r">
                        <Rupees paise={l.unitPaise * l.qty} />
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={2}>{COPY.totals.mrp}</td>
                    <td className="r">
                      <Rupees paise={order.totals.mrpPaise} />
                    </td>
                  </tr>
                  <tr>
                    <td colSpan={2}>{COPY.totals.discount}</td>
                    <td className="r">
                      −<Rupees paise={order.totals.discountPaise} />
                    </td>
                  </tr>
                  {order.totals.prepaidDiscountPaise ? (
                    <tr>
                      <td colSpan={2}>{COPY.totals.prepaid}</td>
                      <td className="r">
                        −<Rupees paise={order.totals.prepaidDiscountPaise} />
                      </td>
                    </tr>
                  ) : null}
                  <tr>
                    <td colSpan={2}>{COPY.totals.delivery}</td>
                    <td className="r">{COPY.totals.free}</td>
                  </tr>
                  <tr>
                    <td colSpan={2}>{COPY.totals.total}</td>
                    <td className="r">
                      <Rupees paise={order.totals.payablePaise} />
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>
        </div>
        <div className="stack">
          <section className="panel" aria-labelledby="h-pay">
            <div className="panel-head">
              <h2 id="h-pay">{COPY.paymentTitle}</h2>
            </div>
            <div className="panel-body">
              <dl className="kv">
                <dt>{COPY.kv.payment}</dt>
                <dd>
                  <PayChip order={order} />
                </dd>
                {order.payment.paidAt && (
                  <>
                    <dt>{COPY.kv.paidAt}</dt>
                    <dd>{formatIstStamp(order.payment.paidAt)}</dd>
                  </>
                )}
                {order.payment.method === "cod" && (
                  <>
                    <dt>{COPY.kv.cash}</dt>
                    <dd>
                      {order.payment.codCollectedAt
                        ? COPY.cashCollected(formatIstStamp(order.payment.codCollectedAt))
                        : COPY.cashNotCollected}
                    </dd>
                  </>
                )}
                {refund && (
                  <>
                    <dt>{COPY.kv.refund}</dt>
                    <dd>{refund}</dd>
                  </>
                )}
                {order.payment.checkBlocked && (
                  <>
                    <dt>{COPY.kv.blocked}</dt>
                    <dd>{COPY.checkBlocked}</dd>
                  </>
                )}
                <dt>{COPY.kv.prescription}</dt>
                <dd>
                  <RxChip status={order.rx?.status ?? null} />
                  {order.rx && hasCap(me, "rx.read") && (
                    <>
                      {" "}
                      <Link href={`/admin/prescriptions/${order.rx.id}`} prefetch={false}>
                        {order.rx.id.slice(-6)}
                      </Link>
                    </>
                  )}
                </dd>
              </dl>
              {blocked && hasCap(me, "queues.act") && (
                <div className="q-detail">
                  {order.payment.checkBlocked && <CheckBlockedActions row={order} act={held} />}
                  {order.flags.refundBlocked && <RefundBlockedActions row={order} act={held} />}
                </div>
              )}
              {blocked && hasCap(me, "queues.act") && (
                <p style={{ marginTop: "0.75rem" }}>
                  <Link href="/admin/queues" prefetch={false}>
                    {COPY.queuesLink}
                  </Link>
                </p>
              )}
            </div>
          </section>
          {/* Keyed by rev: an action that moved the order may have queued a message (D24 Minor 3). */}
          <NotificationsPanel
            key={order.rev}
            kind="order"
            number={order.number}
            smsOffered={smsOffered}
          />
          <section className="panel" aria-labelledby="h-addr">
            <div className="panel-head">
              <h2 id="h-addr">{COPY.customerTitle}</h2>
            </div>
            <div className="panel-body">
              <p>
                <strong>{addr.name}</strong>
                <br />
                {addr.mobile}
              </p>
              <p style={{ marginTop: "0.5rem" }}>
                {addr.line1}
                {addr.line2 ? `, ${addr.line2}` : ""}
                {addr.landmark ? `, ${addr.landmark}` : ""}
                <br />
                {addr.city}, {addr.state} {addr.pincode}
              </p>
            </div>
          </section>
          {order.shipment && (
            <section className="panel" aria-labelledby="h-ship">
              <div className="panel-head">
                <h2 id="h-ship">{COPY.shipmentTitle}</h2>
              </div>
              <div className="panel-body">
                <dl className="kv">
                  <dt>{COPY.shipment.courier}</dt>
                  <dd>{order.shipment.courier}</dd>
                  <dt>{COPY.shipment.awb}</dt>
                  <dd>{order.shipment.awb}</dd>
                  {url?.startsWith("https://") && (
                    <>
                      <dt>{COPY.shipment.tracking}</dt>
                      <dd>
                        <a href={url} target="_blank" rel="noopener noreferrer">
                          {COPY.shipment.tracking}
                        </a>
                      </dd>
                    </>
                  )}
                </dl>
              </div>
            </section>
          )}
          {order.cancel && (
            <section className="panel" aria-labelledby="h-cancel">
              <div className="panel-head">
                <h2 id="h-cancel">{COPY.cancelTitle}</h2>
              </div>
              <div className="panel-body">
                <p>
                  {COPY.cancelledBy(
                    COPY.actors[order.cancel.by],
                    words(COPY.reasons, order.cancel.reason),
                  )}
                </p>
                {order.cancel.note && <p className="muted">{order.cancel.note}</p>}
              </div>
            </section>
          )}
          {order.return && (
            <section className="panel" aria-labelledby="h-return">
              <div className="panel-head">
                <h2 id="h-return">{COPY.returnTitle}</h2>
              </div>
              <div className="panel-body">
                <p>{COPY.returnStates[order.return.status]}</p>
                {order.return.status === "approved" && order.return.settlement === "offline" && (
                  <p className="muted">
                    {order.return.settled
                      ? COPY.returnCash.done
                      : order.payment.codCollectedAt
                        ? COPY.returnCash.due
                        : COPY.returnCash.unrecorded}
                  </p>
                )}
              </div>
            </section>
          )}
          {deliveredAt && !order.return && hasCap(me, "returns.act") && (
            <section className="panel" aria-labelledby="h-open-return">
              <div className="panel-head">
                <h2 id="h-open-return">{ADMIN_COPY.queues.returnForm.title}</h2>
              </div>
              <div className="panel-body">
                {/* Not keyed by rev: a stale answer keeps what was typed, and the error, while the
                    order is read again. */}
                <ReturnForm
                  number={order.number}
                  rev={order.rev}
                  deliveredAt={deliveredAt}
                  disabled={sync !== "idle"}
                  onDone={(said, reload) => {
                    // A success closes the form, so it is said at the top. A refusal is said at
                    // the form, and at the top only if the reload closes the form too (a return a
                    // colleague just opened): see the effect on `order`.
                    // Kept only when a reload follows (it alone can close the form); a success
                    // drops any earlier one, so an old refusal never replaces this answer.
                    returnRefusal.current =
                      said.kind === "error" && reload ? { ...said, reload } : null;
                    if (said.kind === "ok") setNotice({ ...said, reload });
                    if (reload) {
                      setSync("reloading");
                      load(true);
                    }
                  }}
                />
              </div>
            </section>
          )}
          {order.otherOrders.length > 0 && (
            <section className="panel" aria-labelledby="h-other">
              <div className="panel-head">
                <h2 id="h-other">{COPY.otherTitle}</h2>
              </div>
              <ul className="attn">
                {order.otherOrders.map((o) => (
                  <li key={o.number}>
                    <Link href={`/admin/orders/${o.number}`} prefetch={false}>
                      <span>
                        <span className="id">{o.number}</span>
                        {o.possibleDuplicate && <span className="muted"> · {COPY.duplicate}</span>}
                      </span>
                      <StatusChip status={o.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </>
  );
}
