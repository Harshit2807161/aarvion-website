/**
 * What staff see of the notifications outbox (Phase D, Task D13): the dead-letter list and an
 * order's messages. Reads only (the writes are `outbox.ts`, the collection's only writer), which
 * is why the order lookup lives here: it names `ORDERS_COLLECTION` without making the outbox a
 * writer the order-writers scan would have to judge. Server only; nothing here logs, and a row
 * never carries `vars` (it holds the order link) or a destination, only `toMasked`.
 */
import { ObjectId, type Filter } from "mongodb";
import { getDb } from "../db/client.ts";
import { ORDERS_COLLECTION } from "../orders/orders.ts";
import {
  NOTIFICATIONS_COLLECTION,
  ORDER_MESSAGES,
  canResend,
  listForOrder,
  type NotificationDoc,
  type NotifyError,
} from "./outbox.ts";
import type { NotifyChannel, NotifyType } from "./rules.ts";

export type StaffNotificationRow = {
  id: string;
  orderNumber: string | null;
  type: NotifyType;
  channel: NotifyChannel;
  status: NotificationDoc["status"];
  attempts: number;
  lastError: NotifyError | null;
  /** `maskPhone` / `maskEmail`, set when a send went out; else null. */
  toMasked: string | null;
  createdAt: string;
  sentAt: string | null;
  /** The copy a resend made, once there is one. */
  resentAs: string | null;
  /** Dead, not resent yet, not stale (by error or by the original's age) and under the cap. */
  canResend: boolean;
  /** The resend needs staff to confirm they checked the customer did not get the message. */
  confirmRequired: boolean;
};

const STAFF_PAGE = 50;
const STAFF_PAGE_MAX = 100;

function staffRow(n: NotificationDoc, orderNumber: string | null, now: Date): StaffNotificationRow {
  const can = canResend(n, now);
  return {
    id: n._id.toHexString(),
    orderNumber,
    type: n.type,
    channel: n.channel,
    status: n.status,
    attempts: n.attempts,
    lastError: n.lastError,
    toMasked: n.toMasked,
    createdAt: n.createdAt.toISOString(),
    sentAt: n.sentAt ? n.sentAt.toISOString() : null,
    resentAs: n.resentAs ? n.resentAs.toHexString() : null,
    canResend: can,
    confirmRequired: can && n.lastError === "outcome_unknown",
  };
}

const notifications = async () =>
  (await getDb()).collection<NotificationDoc>(NOTIFICATIONS_COLLECTION);
const orders = async () =>
  (await getDb()).collection<{ _id: ObjectId; number: string }>(ORDERS_COLLECTION);

async function orderNumbers(orderIds: ObjectId[]): Promise<Map<string, string>> {
  const found = await (
    await orders()
  )
    .find({ _id: { $in: orderIds } }, { projection: { number: 1 } })
    .toArray();
  return new Map(found.map((o) => [o._id.toHexString(), o.number]));
}

/**
 * The dead messages for the staff queue, newest first, `after` the id of the last row of the
 * previous page (a malformed one gives an empty page). `next` is that last row's id while more
 * remain. `now` judges `canResend` (age).
 */
export async function listForStaff(f: {
  status: "dead";
  after?: string;
  limit?: number;
  now: Date;
}): Promise<{ rows: StaffNotificationRow[]; next: string | null }> {
  const limit = Math.min(Math.max(Math.trunc(f.limit ?? STAFF_PAGE), 1), STAFF_PAGE_MAX);
  // Order messages only: an enquiry email has no order and is not resent (B1).
  const filter: Filter<NotificationDoc> = { status: f.status, ...ORDER_MESSAGES };
  if (f.after !== undefined) {
    if (!ObjectId.isValid(f.after)) return { rows: [], next: null };
    filter._id = { $lt: new ObjectId(f.after) };
  }
  const docs = await (
    await notifications()
  )
    .find(filter)
    .sort({ _id: -1 })
    .limit(limit + 1)
    .toArray();
  const page = docs.slice(0, limit);
  const numbers = await orderNumbers(page.map((n) => n.orderId));
  return {
    rows: page.map((n) => staffRow(n, numbers.get(n.orderId.toHexString()) ?? null, f.now)),
    next: docs.length > limit ? page[page.length - 1]!._id.toHexString() : null,
  };
}

/** An order's messages of every status as staff rows, oldest first; null when no such order. */
export async function listForOrderNumber(
  number: string,
  now: Date,
): Promise<StaffNotificationRow[] | null> {
  const order = await (await orders()).findOne({ number }, { projection: { number: 1 } });
  if (!order) return null;
  return (await listForOrder(order._id)).map((n) => staffRow(n, order.number, now));
}
