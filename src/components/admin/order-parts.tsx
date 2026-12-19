import type { StaffOrderRow } from "@/server/admin/orders";
import { pickText, type OrderLine } from "@/server/orders/rules";
import type { OrderStatus } from "@/server/orders/status";
import { ADMIN_COPY } from "./admin-copy";

const COPY = ADMIN_COPY.orders;

const STATUS_TONE: Record<OrderStatus, string> = {
  pending_payment: "neutral",
  placed: "neutral",
  on_hold: "danger",
  confirmed: "active",
  packed: "active",
  shipped: "active",
  delivered: "ok",
  cancelled: "neutral",
};

/** The status as the prototype's chip: its words and tone. */
export function StatusChip({ status }: { status: OrderStatus }) {
  return <span className={`chip ${STATUS_TONE[status]}`}>{COPY.statusChip[status]}</span>;
}

const RX_TONE = { under_review: "warn", approved: "ok", rejected: "danger", expired: "danger" };

/** The Rx status staff may see, or a dash for an order with no prescription. */
export function RxChip({ status }: { status: StaffOrderRow["rxStatus"] }) {
  if (!status) return <span aria-label={COPY.rx.none}>{COPY.rx.none}</span>;
  return <span className={`chip ${RX_TONE[status]}`}>{COPY.rx[status]}</span>;
}

/** "Online · Paid", "COD · To collect": the method and where the money stands. */
export function payWords(o: Pick<StaffOrderRow, "method" | "paymentStatus" | "flags">): string {
  const method = o.method === "cod" ? COPY.cod : COPY.online;
  if (o.method === "cod" && o.paymentStatus === "pending") {
    // A COD order's payment stays "pending" even after the cash is recorded (`codCollectedAt`).
    const state = o.flags.codCollected
      ? COPY.pay.codCollected
      : o.flags.codToCollect
        ? COPY.pay.codDue
        : COPY.pay.pending;
    return `${method} · ${state}`;
  }
  return `${method} · ${COPY.pay[o.paymentStatus]}`;
}

export function PayChip({
  order,
}: {
  order: Pick<StaffOrderRow, "method" | "paymentStatus" | "flags">;
}) {
  const tone =
    order.paymentStatus === "paid" || order.flags.codCollected
      ? "ok"
      : order.paymentStatus === "refund_pending" || order.flags.codToCollect
        ? "warn"
        : "neutral";
  return <span className={`chip ${tone}`}>{payWords(order)}</span>;
}

/**
 * What to take off the shelf for a line, with the packs it was sold as underneath. One cell, on two
 * lines: as neighbouring columns "2" and "2 strips" read as "22 strips".
 */
export function PickCell({
  line,
}: {
  line: Pick<OrderLine, "packLabel" | "stripsPerPack" | "qty">;
}) {
  return (
    <>
      <strong>{pickText(line)}</strong>
      <span className="muted" style={{ display: "block", fontSize: "0.75rem" }}>
        {COPY.packs(line.qty)}
      </span>
    </>
  );
}
