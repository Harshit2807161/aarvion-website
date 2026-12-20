import { Icon, type IconName } from "@/components/base/icon";
import { formatIstDay, RX_REJECT_REASONS } from "@/components/rx/rx-page-copy";
import { formatRupees } from "@/lib/format/rupees";
import type { OrderView, TimelineStep } from "@/server/orders/view";
import {
  CANCEL_REASON_LABELS,
  endedRevoked,
  ORDER_COPY,
  rxRejectedCancel,
  unpaidRejected,
} from "./order-copy";
import { formatIstStamp } from "./order-time";

const S = ORDER_COPY.status;

/** The order's `.tl`: the steps of `TimelineStep`, with IST times (prototype `timeline()`). */
export function OrderTimeline({
  order,
  confirming = false,
}: {
  order: OrderView;
  /** This tab sent a payment the server has not confirmed (the page knows; the view does not). */
  confirming?: boolean;
}) {
  return (
    <ol className="tl" aria-label={S.heading}>
      {/* No later step will happen to an unpaid order on a rejected prescription. */}
      {(unpaidRejected(order) ? order.timeline.slice(0, 1) : order.timeline).map((s) => (
        <Step key={s.key} step={s} order={order} confirming={confirming} />
      ))}
    </ol>
  );
}

const CLASS = { done: "is-done", current: "is-current", todo: "is-todo", bad: "is-hold" } as const;

/** Only an https link is followed; any other scheme is shown as plain text. */
export function safeHttps(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/**
 * The courier, and its tracking page while the parcel is on its way. A cancelled order (returned
 * to sender) names the courier only: there is nothing left to track (returns-flow ruling, H16).
 */
function Tracking({
  shipment,
  live,
}: {
  shipment: NonNullable<TimelineStep["shipment"]>;
  live: boolean;
}) {
  if (!live) {
    return (
      <span className="track">
        <span>{shipment.courier}</span>
      </span>
    );
  }
  const href = safeHttps(shipment.trackingUrl);
  return (
    <span className="track">
      <span>{shipment.courier}</span>
      {href ? (
        <a className="link" href={href} target="_blank" rel="noopener noreferrer">
          {S.track}
        </a>
      ) : shipment.trackingUrl ? (
        <span className="track-url mono">{shipment.trackingUrl}</span>
      ) : null}
    </span>
  );
}

function Step({
  step,
  order,
  confirming,
}: {
  step: TimelineStep;
  order: OrderView;
  confirming: boolean;
}) {
  const { state, key } = step;
  const prepaid = order.payment.method === "prepaid";
  const amount = formatRupees(order.totals.payablePaise);
  const unpaid = key === "placed" && state === "current";
  let cls: string = CLASS[state];
  let icon: IconName | null = state === "done" ? "check" : null;
  let title: string = S.steps[key === "cancelled" ? "cancelled" : key];
  let body: React.ReactNode = null;
  // The server's `current` is the step the order is at now, not one it has reached: its title is
  // the plain step name, said to be "in progress" to a screen reader, never "Shipped: on its way".
  // (`placed` and `rx` have their own in-progress titles.)
  const inProgress = state === "current" && key !== "placed" && key !== "rx";

  if (key === "placed" && unpaidRejected(order)) {
    title = S.checkingPayment;
    body = S.cannotPay;
  } else if (key === "placed") {
    title = unpaid ? S.steps.awaitingPayment : S.steps.placed;
    // An online order that is not confirmed paid never says "to pay": the payment may have been
    // sent (confirming), or taken (a cancelled order), so it says what the page says.
    const notPaid = prepaid && order.payment.status === "pending";
    body =
      notPaid && order.status === "cancelled"
        ? ORDER_COPY.head.cancelled.maybePaid
        : notPaid && confirming
          ? ORDER_COPY.payment.confirmingNote
          : unpaid || notPaid
            ? S.unpaid(amount)
            : prepaid
              ? S.paidOnline(amount)
              : S.cod(amount);
  } else if (key === "rx") {
    if (step.rx === "rejected" && (rxRejectedCancel(order) || endedRevoked(order))) {
      title = S.rxRejected;
      icon = "close";
      body = RX_REJECT_REASONS[order.rx?.rejection?.reason ?? "other"];
    } else if (step.rx === "rejected") {
      title = S.steps.rxHold;
      icon = "hold";
      body = order.status === "on_hold" ? S.rxHoldText : null;
    } else if (step.rx === "approved") {
      title = S.steps.rxApproved;
      body = order.rx?.validUntilDay ? S.validUntil(formatIstDay(order.rx.validUntilDay)) : null;
    } else {
      title = S.steps.rx;
      body = state === "current" ? S.rxChecking : null;
    }
  } else if (key === "shipped") {
    if (step.shipment)
      body = <Tracking shipment={step.shipment} live={order.status !== "cancelled"} />;
  } else if (key === "cancelled") {
    cls = "is-cancel";
    icon = "close";
    // Who cancelled comes from the order, never from the reason: staff and the system can use
    // `other` as well. Only the customer's own cancel is "by you", with their reason.
    const reason = order.cancel?.reason;
    const byYou = order.cancel?.by === "customer";
    const label =
      byYou && reason && reason in CANCEL_REASON_LABELS
        ? CANCEL_REASON_LABELS[reason as keyof typeof CANCEL_REASON_LABELS]
        : null;
    title = byYou ? S.steps.cancelledByYou : S.steps.cancelled;
    body = label
      ? S.reason(label)
      : reason === "payment_not_completed"
        ? S.notPaid
        : reason === "superseded"
          ? S.superseded
          : reason === "out_of_stock"
            ? S.outOfStock
            : reason === "rto"
              ? S.returnedToSender
              : rxRejectedCancel(order)
                ? S.rxRejectedWhy
                : null;
  } else if (key === "confirmed" && state === "bad") {
    cls = "is-hold";
    icon = "hold";
  }

  return (
    <li
      className={`tl-item ${cls}`}
      aria-current={
        state === "current" || (state === "bad" && key !== "cancelled") ? "step" : undefined
      }
    >
      <span className="tl-dot">{icon ? <Icon name={icon} size={18} /> : null}</span>
      <div className="tl-body">
        <p className="tl-title">
          {title}
          {state === "todo" ? <span className="sr-only">{S.notYet}</span> : null}
          {inProgress ? <span className="sr-only">{S.inProgress}</span> : null}
        </p>
        {step.at ? <p className="tl-meta">{formatIstStamp(step.at)}</p> : null}
        {body ? <p className="tl-text">{body}</p> : null}
      </div>
    </li>
  );
}
