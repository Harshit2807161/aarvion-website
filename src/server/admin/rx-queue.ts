/**
 * The pharmacist's prescription queue and one prescription's staff view (Phase D, Task D5). Reads
 * only; the decision is `admin/rx-review.ts`. Server only. These views carry the patient's name
 * and the doctor's details, so nothing here logs, and the routes that return them need `rx.read`
 * (operations never get them: ruling R16, their order views carry `{ id, status }` instead).
 */
import { ObjectId, type Filter, type Sort } from "mongodb";
import type { StaffRole } from "../auth/roles.ts";
import { getDb } from "../db/client.ts";
import { HttpError } from "../http.ts";
import { RX_STATUS_AWAITING_CONFIRM, rxRejectEffect, type RxRejectEffect } from "./rules.ts";
import { ORDERS_COLLECTION, type OrderDoc } from "../orders/orders.ts";
import { stripsOf } from "../orders/rules.ts";
import type { OrderStatus, PaymentMethod, PaymentStatus } from "../orders/status.ts";
import { itemsLabel } from "../orders/view.ts";
import { PRESCRIPTIONS_COLLECTION, type RxDoc, getRxById } from "../prescriptions/prescriptions.ts";
import type { RxReview, RxStatus } from "../prescriptions/review.ts";
import { isRxValidOn, istDay } from "../prescriptions/validity.ts";

export const RX_QUEUE_PAGE = 50;
const RX_QUEUE_MAX = 100;

const ID_CURSOR_RE = /^[0-9a-f]{24}$/;
/** A decided tab's cursor: `<reviewAtMs>.<idHex>` (`n` for a decided Rx with no review). */
const DECIDED_CURSOR_RE = /^(\d{1,15}|n)\.([0-9a-f]{24})$/;

/** The decided-tab cursor of `rx`: its sort key, so the row itself is never looked up again. */
export const rxDecidedCursor = (rx: Pick<RxDoc, "_id" | "review">): string =>
  `${rx.review ? rx.review.at.getTime() : "n"}.${rx._id.toHexString()}`;

export type RxQueueRow = {
  id: string;
  patientName: string;
  kind: "image" | "pdf";
  pages: number;
  uploadedAt: string;
  status: RxStatus;
  orders: {
    number: string;
    status: OrderStatus;
    itemsLabel: string;
    method: PaymentMethod;
    /**
     * True for a `placed` order on an approved Rx: the approval raced a prepaid capture, so the
     * cascade found the order still `pending_payment` and nothing confirmed it afterwards. Staff
     * confirm it by hand from the order.
     */
    needsConfirm: boolean;
  }[];
};

export type RxStaffReview = {
  kind: RxReview["kind"];
  byName: string;
  /** Null on a decision recorded before the role was stored. */
  byRole: StaffRole | null;
  /** Null when the reviewer had none (an admin). */
  pharmacistRegNo: string | null;
  at: string;
  doctorName?: string;
  doctorRegNo?: string;
  reason?: string;
  note?: string | null;
  revoked?: boolean;
};

export type RxStaffView = Omit<RxQueueRow, "orders"> & {
  review: RxStaffReview | null;
  /** IST calendar days ("YYYY-MM-DD"); `validUntilDay` is the last valid day (inclusive). */
  rxDateDay: string | null;
  validUntilDay: string | null;
  /** An approved Rx that is outside its validity window now. */
  expired: boolean;
  orders: {
    number: string;
    status: OrderStatus;
    /** What rejecting (or revoking) now does to it, and its payment, for the staff confirmation. */
    onReject: RxRejectEffect;
    method: PaymentMethod;
    paymentStatus: PaymentStatus;
    payablePaise: number;
    lines: { name: string; packLabel: string; stripsPerPack: number; qty: number }[];
  }[];
};

const rxCol = async () => (await getDb()).collection<RxDoc>(PRESCRIPTIONS_COLLECTION);
const ordersCol = async () => (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION);

/** The orders attached to any of `rxIds` (`rxId_status`), oldest first. */
async function ordersOf(rxIds: ObjectId[]): Promise<Map<string, OrderDoc[]>> {
  const out = new Map<string, OrderDoc[]>();
  if (rxIds.length === 0) return out;
  const found = await (
    await ordersCol()
  )
    .find({ rxId: { $in: rxIds } })
    .sort({ createdAt: 1, _id: 1 })
    .toArray();
  for (const o of found) {
    const key = o.rxId!.toHexString();
    out.set(key, [...(out.get(key) ?? []), o]);
  }
  return out;
}

const base = (rx: RxDoc) => ({
  id: rx._id.toHexString(),
  patientName: rx.patientName,
  kind: rx.file.kind,
  pages: rx.file.pages,
  uploadedAt: rx.createdAt.toISOString(),
  status: rx.status,
});

/**
 * One page of the queue for `status`: pending oldest first (`status_createdAt`); approved and
 * rejected newest decision first (`review.at`, no index: a decided tab is read rarely and a page
 * is 50). `next` is the cursor of the following page while more remain, else null; `after` is it.
 *
 * The pending tab's cursor is the last row's id, found by id alone (deciding the last row must
 * not end the list); an id that is gone gives an empty page. A decided tab's cursor carries the
 * sort key itself, `<reviewAtMs>.<idHex>` (`rxDecidedCursor`), like the orders list: the row it
 * came from may have moved tabs since (a revoke turns approved into rejected), and looking it up
 * would end the list early (D24 I3). Anything else is 400 `invalid_cursor`.
 */
export async function listRxQueue(i: {
  status: RxStatus;
  after?: string;
  limit?: number;
}): Promise<{ rows: RxQueueRow[]; next: string | null }> {
  const limit = Math.min(Math.max(Math.trunc(i.limit ?? RX_QUEUE_PAGE), 1), RX_QUEUE_MAX);
  const col = await rxCol();
  const decided = i.status !== "pending";
  const filter: Filter<RxDoc> = { status: i.status };
  if (i.after !== undefined && !decided) {
    if (!ID_CURSOR_RE.test(i.after)) throw new HttpError(400, "invalid_cursor");
    const cursor = await col.findOne({ _id: new ObjectId(i.after) });
    if (!cursor) return { rows: [], next: null };
    filter.$or = [
      { createdAt: { $gt: cursor.createdAt } },
      { createdAt: cursor.createdAt, _id: { $gt: cursor._id } },
    ];
  } else if (i.after !== undefined) {
    const m = DECIDED_CURSOR_RE.exec(i.after);
    if (!m) throw new HttpError(400, "invalid_cursor");
    const id = new ObjectId(m[2]!);
    if (m[1] === "n") {
      filter.review = null;
      filter._id = { $lt: id };
    } else {
      const at = new Date(Number(m[1]));
      filter.$or = [
        { "review.at": { $lt: at } },
        { "review.at": at, _id: { $lt: id } },
        { review: null },
      ];
    }
  }
  const sort: Sort = decided ? { "review.at": -1, _id: -1 } : { createdAt: 1, _id: 1 };
  const docs = await col
    .find(filter)
    .sort(sort)
    .limit(limit + 1)
    .toArray();
  const page = docs.slice(0, limit);
  const orders = await ordersOf(page.map((r) => r._id));
  const rows = page.map((rx): RxQueueRow => ({
    ...base(rx),
    orders: (orders.get(rx._id.toHexString()) ?? []).map((o) => ({
      number: o.number,
      status: o.status,
      itemsLabel: itemsLabel(o.lines),
      method: o.payment.method,
      needsConfirm: rx.status === RX_STATUS_AWAITING_CONFIRM && o.status === "placed",
    })),
  }));
  const last = page.at(-1);
  const next =
    docs.length > limit && last ? (decided ? rxDecidedCursor(last) : last._id.toHexString()) : null;
  return { rows, next };
}

/** The last valid day of a stored `validUntil` (the exclusive instant after it). */
const lastValidDay = (validUntil: Date) => istDay(new Date(validUntil.getTime() - 1));

/** One prescription as the pharmacist sees it, or null when there is none. `now` judges expiry. */
export async function getRxForStaff(id: ObjectId, now: Date): Promise<RxStaffView | null> {
  const rx = await getRxById(id);
  if (!rx) return null;
  const orders = (await ordersOf([rx._id])).get(rx._id.toHexString()) ?? [];
  const r = rx.review;
  return {
    ...base(rx),
    review: r
      ? {
          kind: r.kind,
          byName: r.byName,
          byRole: r.byRole ?? null,
          pharmacistRegNo: r.pharmacistRegNo,
          at: r.at.toISOString(),
          ...(r.kind === "approved"
            ? { doctorName: r.doctorName, doctorRegNo: r.doctorRegNo }
            : { reason: r.reason, note: r.note, revoked: r.revoked }),
        }
      : null,
    rxDateDay: rx.rxDate ? istDay(rx.rxDate) : null,
    validUntilDay: rx.validUntil ? lastValidDay(rx.validUntil) : null,
    expired: rx.status === "approved" && !isRxValidOn(rx, now),
    orders: orders.map((o) => ({
      number: o.number,
      status: o.status,
      onReject: rxRejectEffect(o.status),
      method: o.payment.method,
      paymentStatus: o.payment.status,
      payablePaise: o.totals.payablePaise,
      lines: o.lines.map((l) => ({
        name: l.name,
        packLabel: l.packLabel,
        stripsPerPack: stripsOf(l),
        qty: l.qty,
      })),
    })),
  };
}
