/**
 * The pharmacist's prescription queue and one prescription's staff view (Phase D, Task D5). Reads
 * only; the decision is `admin/rx-review.ts`. Server only. These views carry the patient's name
 * and the doctor's details, so nothing here logs, and the routes that return them need `rx.read`
 * (operations never get them: ruling R16, their order views carry `{ id, status }` instead).
 */
import { ObjectId, type Filter, type Sort } from "mongodb";
import { getDb } from "../db/client.ts";
import { RX_STATUS_AWAITING_CONFIRM } from "./rules.ts";
import { ORDERS_COLLECTION, type OrderDoc } from "../orders/orders.ts";
import type { OrderStatus, PaymentMethod } from "../orders/status.ts";
import { itemsLabel } from "../orders/view.ts";
import { PRESCRIPTIONS_COLLECTION, type RxDoc, getRxById } from "../prescriptions/prescriptions.ts";
import type { RxReview, RxStatus } from "../prescriptions/review.ts";
import { isRxValidOn, istDay } from "../prescriptions/validity.ts";

export const RX_QUEUE_PAGE = 50;
const RX_QUEUE_MAX = 100;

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
  pharmacistRegNo: string;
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
    lines: { name: string; packLabel: string; qty: number }[];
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
 * is 50). `after` is the id of the last row of the previous page; an id that is gone gives an empty page
 * (the pending tab finds it by id alone: deciding the last row must not end the list). `next` is the last row's id while more remain, else null.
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
  if (i.after !== undefined) {
    const cursor = ObjectId.isValid(i.after)
      ? await col.findOne({ _id: new ObjectId(i.after), ...(decided ? { status: i.status } : {}) })
      : null;
    if (!cursor) return { rows: [], next: null };
    if (!decided) {
      filter.$or = [
        { createdAt: { $gt: cursor.createdAt } },
        { createdAt: cursor.createdAt, _id: { $gt: cursor._id } },
      ];
    } else if (cursor.review) {
      filter.$or = [
        { "review.at": { $lt: cursor.review.at } },
        { "review.at": cursor.review.at, _id: { $lt: cursor._id } },
        { review: null },
      ];
    } else {
      filter.review = null;
      filter._id = { $lt: cursor._id };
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
  return { rows, next: docs.length > limit ? page[page.length - 1]!._id.toHexString() : null };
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
      lines: o.lines.map((l) => ({ name: l.name, packLabel: l.packLabel, qty: l.qty })),
    })),
  };
}
