import type { ClientSession, Filter, ObjectId } from "mongodb";
import { z } from "zod";
import { plainText, type AddressSnapshot } from "../account/addresses.ts";
import { appendAudit, type AuditEntry } from "../audit.ts";
import { USERS_COLLECTION } from "../auth/users.ts";
import { fenceUserCart } from "../cart/carts.ts";
import type { CartTotals } from "../catalogue/cart-totals.ts";
import { getDb } from "../db/client.ts";
import { registerIndexes } from "../db/indexes.ts";
import { withTransaction } from "../db/transaction.ts";
import { enqueueOrderNotifications, enqueueRefunded } from "../notifications/enqueue.ts";
import { PRESCRIPTIONS_COLLECTION, type RxDoc } from "../prescriptions/prescriptions.ts";
import { isRxValidOn, type RxSnapshot } from "../prescriptions/validity.ts";
import { CANCEL_NOTE_MAX, CANCEL_REASONS, type OrderLine } from "./rules.ts";
import {
  RX_STATUS_AWAITING_CONFIRM,
  STAFF_CANCEL_CODES,
  type ReturnReason,
} from "../admin/rules.ts";
import {
  LATE_CANCEL_REASON,
  RX_REJECTED_CANCEL_REASON,
  transition,
  type Actor,
  type OrderEffect,
  type OrderStatus,
  type PaymentMethod,
  type PaymentStatus,
  type StatusHistoryEntry,
  type TransitionErrorCode,
} from "./status.ts";

/**
 * The order store (Mongo). Ownership is part of every customer read's filter, so another user's
 * order is the same miss as no order. Nothing here logs: an order holds an address and a cancel
 * note, and callers log ids at most. No function takes a clock: callers pass `now`.
 */
export const ORDERS_COLLECTION = "orders";

registerIndexes(ORDERS_COLLECTION, [
  { key: { number: 1 }, name: "number_unique", unique: true },
  // A replayed placement (a double tap, a retry) finds the order its key made.
  { key: { userId: 1, idempotencyKey: 1 }, name: "userId_idempotencyKey_unique", unique: true },
  { key: { userId: 1, createdAt: -1 }, name: "userId_createdAt_desc" },
  // The cron's and the staff list's scans by status, oldest change first (`_id` breaks ties, the
  // keyset order). Replaces `status_updatedAt` (same keys without `_id`): drop that one by hand.
  { key: { status: 1, updatedAt: 1, _id: 1 }, name: "status_updatedAt_id" },
  // The dashboard's "orders today" count (a range over the IST day).
  { key: { createdAt: -1 }, name: "createdAt_desc" },
  // The staff list with no status: oldest change first, `_id` breaking ties (the keyset order).
  { key: { updatedAt: 1, _id: 1 }, name: "updatedAt_id" },
  // Partial: a COD or not-yet-created gateway order has none. Lookups carry `$type: "string"`.
  {
    key: { "payment.gatewayOrderId": 1 },
    name: "payment_gatewayOrderId_unique",
    unique: true,
    partialFilterExpression: { "payment.gatewayOrderId": { $type: "string" } },
  },
  // The orders an Rx is attached to (a rejection cancels or holds them, `admin/rx-review.ts`).
  { key: { rxId: 1, status: 1 }, name: "rxId_status" },
  // Partial: only orders that ever had a return. The staff return queues (`return_open`,
  // `returns_cash_due`) read it in their keyset order; their filters carry `$type: "string"`.
  {
    key: { "return.status": 1, updatedAt: 1, _id: 1 },
    name: "return_status_updatedAt_id",
    partialFilterExpression: { "return.status": { $type: "string" } },
  },
  // Partial, one per payment queue the dashboard counts on every load (D24 Minor 9): each holds
  // only the orders in its queue, in the staff list's keyset order. `QUEUE_FILTER` implies each
  // `partialFilterExpression`, so the planner can use it.
  {
    key: { updatedAt: 1, _id: 1 },
    name: "refund_blocked_updatedAt_id",
    partialFilterExpression: { "payment.refund.blocked": { $type: "string" } },
  },
  {
    key: { updatedAt: 1, _id: 1 },
    name: "refund_pending_updatedAt_id",
    partialFilterExpression: { "payment.status": "refund_pending" },
  },
  // Delivered COD orders, collected or not; the queue's `codCollectedAt: null` is the leading
  // key's equality, so only the uncollected ones are scanned, already in keyset order.
  {
    key: { "payment.codCollectedAt": 1, updatedAt: 1, _id: 1 },
    name: "cod_to_collect_updatedAt_id",
    partialFilterExpression: { status: "delivered", "payment.method": "cod" },
  },
]);

export type OrderRefund = {
  id: string | null;
  claimUntil: Date | null;
  requestedAt: Date | null;
  processedAt: Date | null;
  /** Set only by the store: a refund staff must resolve (phase D); never retried while set. */
  blocked?: RefundBlock | null;
  /** Set only by the cron's poll (O13): when the gateway was last asked about this refund. */
  polledAt?: Date | null;
};

/**
 * A return of a delivered order (phase D): reported by the customer inside the window, opened and
 * then decided by staff. `settlement` is set on approval: `gateway` for a prepaid order (refunded
 * through `executeRefund`) or `offline` for COD (cash handed back by hand, nothing for us to move).
 */
export type OrderReturn = {
  reason: ReturnReason;
  /** When the customer says they found the problem (checked against the window). */
  reportedAt: Date;
  openedAt: Date;
  openedBy: ObjectId;
  status: "open" | "approved" | "rejected";
  decidedAt: Date | null;
  decidedBy: ObjectId | null;
  settlement: "gateway" | "offline" | null;
  /** At most 500 characters. Staff only: never logged, never in an audit row or a message. */
  note: string | null;
  /**
   * When staff handed the cash back for an approved COD return (`settleReturn`); null (or absent
   * on a return stored before this field) until then. Only an `offline` settlement has one.
   */
  settledAt?: Date | null;
  settledBy?: ObjectId | null;
};

export type OrderDoc = {
  _id: ObjectId;
  number: string;
  userId: ObjectId;
  idempotencyKey: string;
  cartRev: number;
  status: OrderStatus;
  lines: OrderLine[];
  totals: CartTotals;
  address: AddressSnapshot;
  rxRequired: boolean;
  rxId: ObjectId | null;
  payment: {
    method: PaymentMethod;
    status: PaymentStatus;
    gatewayOrderId: string | null;
    paymentId: string | null;
    paidAt: Date | null;
    /** Set by phase D. */
    codCollectedAt: Date | null;
    refund: OrderRefund | null;
    /** Set only by the cron (O13): when it last asked the gateway about this unpaid order. */
    checkedAt?: Date | null;
    /** Set only by the cron: failed gateway checks in a row (0 after a check that worked). */
    checkErrors?: number;
    /** Set only by the cron after `PAYMENT_CHECK_MAX_ERRORS` failed checks: left for staff. */
    checkBlocked?: boolean;
    /** Set only by the cron's sweep: when it last asked the gateway about this unpaid cancel. */
    sweptAt?: Date | null;
  };
  cancel: {
    reason: (typeof CANCEL_CODES)[number];
    note: string | null;
    by: Actor;
  } | null;
  /** Set by phase D: a return opened on a delivered order (`openReturn`, `decideReturn`). */
  return?: OrderReturn;
  /** Set by phase D. */
  shipment: { courier: string; awb: string; trackingUrl: string | null } | null;
  statusHistory: StatusHistoryEntry[];
  createdAt: Date;
  updatedAt: Date;
  /**
   * The order's version: 0 on insert, and every write to an order `$inc`s it by 1. A conditional
   * write matches `{ _id, status, rev }` as read, so a concurrent write in between is a conflict.
   */
  rev: number;
};

const orders = async () => (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION);

/** Inserts a new order; its `rev` must be 0. */
export async function insertOrder(doc: OrderDoc, session?: ClientSession): Promise<void> {
  if (doc.rev !== 0) throw new Error("insertOrder: a new order starts at rev 0");
  await (await orders()).insertOne(doc, { session });
}

/** One order by number, only if it belongs to `userId`. */
export async function findOrderForUser(number: string, userId: ObjectId): Promise<OrderDoc | null> {
  return (await orders()).findOne({ number, userId });
}

/** One order by number, whoever owns it: a staff read (`admin/orders.ts`); customer reads use `findOrderForUser`. */
export async function findOrderByNumber(number: string): Promise<OrderDoc | null> {
  return (await orders()).findOne({ number });
}

export async function findOrderByKey(
  userId: ObjectId,
  idempotencyKey: string,
): Promise<OrderDoc | null> {
  return (await orders()).findOne({ userId, idempotencyKey });
}

/** `$type: "string"` matches `payment_gatewayOrderId_unique`'s partial filter, so the index applies. */
export async function findOrderByGatewayOrderId(id: string): Promise<OrderDoc | null> {
  return (await orders()).findOne({ "payment.gatewayOrderId": { $eq: id, $type: "string" } });
}

/** How many orders the list shows; the route reads one more to know whether older ones exist. */
export const ORDER_LIST_LIMIT = 50;

/** The user's orders, newest first. */
export async function listOrdersForUser(
  userId: ObjectId,
  limit = ORDER_LIST_LIMIT,
): Promise<OrderDoc[]> {
  return (await orders()).find({ userId }).sort({ createdAt: -1 }).limit(limit).toArray();
}

/**
 * An approved COD return whose cash-back staff have not recorded (`settleReturn`). `null` also
 * matches a return with no `settledAt` stored. The erase guard and `returnsCashDue` use it.
 */
export const COD_CASH_DUE = {
  // `$type` lets the planner use the partial `return_status_updatedAt_id`.
  "return.status": { $type: "string" as const, $eq: "approved" as const },
  "return.settlement": "offline" as const,
  "return.settledAt": null,
};

/** The staff queues (`admin/orders.ts`): each is one predicate over the stored order. */
export const STAFF_QUEUES = [
  "check_blocked",
  "refund_blocked",
  "refund_pending",
  "cod_to_collect",
  "return_open",
  "needs_confirm",
  "returns_cash_due",
  "rx_lapsed",
] as const;
export type StaffQueue = (typeof STAFF_QUEUES)[number];

/**
 * The predicate of each queue. `check_blocked` needs `pending_payment` (ruling R17: a placed order
 * must not sit in it). `return_open` is a delivered order whose return staff have not decided.
 */
const QUEUE_FILTER: Record<Exclude<StaffQueue, "needs_confirm" | "rx_lapsed">, Filter<OrderDoc>> = {
  check_blocked: { status: "pending_payment", "payment.checkBlocked": true },
  refund_blocked: { "payment.refund.blocked": { $type: "string" } },
  refund_pending: { "payment.status": "refund_pending" },
  cod_to_collect: { status: "delivered", "payment.method": "cod", "payment.codCollectedAt": null },
  return_open: { status: "delivered", "return.status": { $type: "string", $eq: "open" } },
  returns_cash_due: { status: "delivered", ...COD_CASH_DUE },
};

/**
 * `needs_confirm`: `placed` orders that only a staff confirm can move: those with no Rx, and those
 * on an Rx that is already approved (a pending one moves with the pharmacist's decision and is
 * counted under "Rx awaiting review"). The Rx statuses are read for the placed orders' own Rx ids,
 * a small set, so there is one filter and no join.
 */
async function needsConfirmFilter(now: Date): Promise<Filter<OrderDoc>> {
  const rxIds = await (await orders()).distinct("rxId", { status: "placed", rxId: { $ne: null } });
  const snaps = await getRxSnapshots(rxIds.flatMap((id) => (id ? [id] : [])));
  // Approved and still valid at `now`: a confirm on a lapsed Rx is refused (`rx_not_valid`).
  const usable = rxIds.flatMap((id) => {
    const snap = id ? snaps.get(id.toHexString()) : undefined;
    return id && snap && snap.status === RX_STATUS_AWAITING_CONFIRM && isRxValidOn(snap, now)
      ? [id]
      : [];
  });
  return { status: "placed", $or: [{ rxId: null }, { rxId: { $in: usable } }] };
}

/** The statuses an order may still move on from only with a valid Rx (confirm, pack, ship). */
const RX_GATED: OrderStatus[] = ["placed", "confirmed", "packed"];

/**
 * `rx_lapsed`: orders placed, confirmed or packed on an Rx that was approved but is no longer
 * valid at `now` (its date plus six months, or the pharmacist's end date, has passed). Every
 * next step is refused (`rx_not_valid`), so staff put them on hold with `rx_query` and ask the
 * customer for a new prescription. Read like `needs_confirm`: the Rx of those orders, then one filter.
 */
async function rxLapsedFilter(now: Date): Promise<Filter<OrderDoc>> {
  const rxIds = await (
    await orders()
  ).distinct("rxId", { status: { $in: RX_GATED }, rxId: { $ne: null } });
  const snaps = await getRxSnapshots(rxIds.flatMap((id) => (id ? [id] : [])));
  const lapsed = rxIds.flatMap((id) => {
    const snap = id ? snaps.get(id.toHexString()) : undefined;
    return id && snap && snap.status === "approved" && !isRxValidOn(snap, now) ? [id] : [];
  });
  return { status: { $in: RX_GATED }, rxId: { $in: lapsed } };
}

/** The filter of `queue` at `now` (exported for the index tests). */
export const staffQueueFilter = async (queue: StaffQueue, now: Date): Promise<Filter<OrderDoc>> =>
  queue === "needs_confirm"
    ? needsConfirmFilter(now)
    : queue === "rx_lapsed"
      ? rxLapsedFilter(now)
      : QUEUE_FILTER[queue];

/** The order numbers of the orders `ids`, by hex id; an unknown id is absent. */
export async function getOrderNumbers(ids: readonly ObjectId[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const found = await (
    await orders()
  )
    .find({ _id: { $in: [...ids] } }, { projection: { number: 1 } })
    .toArray();
  return new Map(found.map((o) => [o._id.toHexString(), o.number]));
}

/** How many orders are in `queue`. */
export async function countStaffQueue(queue: StaffQueue, now: Date): Promise<number> {
  return (await orders()).countDocuments(await staffQueueFilter(queue, now));
}

/** How many orders are in `status`. */
export async function countOrdersInStatus(status: OrderStatus): Promise<number> {
  return (await orders()).countDocuments({ status });
}

/** The orders created in `[start, end)`, by payment method (`createdAt_desc`). */
export async function countOrdersCreatedBetween(
  start: Date,
  end: Date,
): Promise<{ total: number; cod: number; prepaid: number }> {
  const col = await orders();
  const range = { createdAt: { $gte: start, $lt: end } };
  const [cod, prepaid] = await Promise.all([
    col.countDocuments({ ...range, "payment.method": "cod" }),
    col.countDocuments({ ...range, "payment.method": "prepaid" }),
  ]);
  return { total: cod + prepaid, cod, prepaid };
}

/** How many prescriptions wait for a pharmacist. */
export async function countPendingRx(): Promise<number> {
  return (await getDb())
    .collection<RxDoc>(PRESCRIPTIONS_COLLECTION)
    .countDocuments({ status: "pending" });
}

/**
 * A staff page of orders, oldest change first (`updatedAt`, then `_id`): `status`, a `queue`
 * predicate and an exact `number` combine with AND. `after` is the sort key (`updatedAt`, `_id`) of the last order of the previous page, carried by
 * the cursor, so a later change to that order cannot shift the page. Reads `limit + 1`, so the caller can tell whether a page follows.
 */
export async function listOrdersForStaffPage(i: {
  status?: OrderStatus;
  queue?: StaffQueue;
  number?: string;
  method?: PaymentMethod;
  /** Judges Rx validity for the `needs_confirm` queue. */
  now: Date;
  after?: { updatedAt: Date; id: ObjectId };
  limit: number;
}): Promise<OrderDoc[]> {
  const col = await orders();
  const and: Filter<OrderDoc>[] = [];
  if (i.status) and.push({ status: i.status });
  if (i.queue) and.push(await staffQueueFilter(i.queue, i.now));
  if (i.number) and.push({ number: i.number });
  if (i.method) and.push({ "payment.method": i.method });
  if (i.after) {
    and.push({
      $or: [
        { updatedAt: { $gt: i.after.updatedAt } },
        { updatedAt: i.after.updatedAt, _id: { $gt: i.after.id } },
      ],
    });
  }
  return col
    .find(and.length ? { $and: and } : {})
    .sort({ updatedAt: 1, _id: 1 })
    .limit(i.limit + 1)
    .toArray();
}

/**
 * The user's other orders that were not cancelled, newest first (`userId_createdAt_desc`): the
 * staff detail's duplicate check (ruling R15).
 */
export async function listOtherLiveOrdersForUser(
  userId: ObjectId,
  exceptId: ObjectId,
  limit = 20,
): Promise<OrderDoc[]> {
  return (await orders())
    .find({ userId, _id: { $ne: exceptId }, status: { $ne: "cancelled" } })
    .sort({ createdAt: -1 })
    .limit(limit)
    .toArray();
}

/** The validity fields of each Rx in `ids` (a missing record reads as rejected), keyed by id hex. */
export async function getRxSnapshots(ids: readonly ObjectId[]): Promise<Map<string, RxSnapshot>> {
  const out = new Map<string, RxSnapshot>();
  if (ids.length === 0) return out;
  const docs = await (
    await getDb()
  )
    .collection<RxDoc>(PRESCRIPTIONS_COLLECTION)
    .find({ _id: { $in: [...ids] } }, { projection: { status: 1, rxDate: 1, validUntil: 1 } })
    .toArray();
  for (const d of docs) {
    out.set(d._id.toHexString(), { status: d.status, rxDate: d.rxDate, validUntil: d.validUntil });
  }
  for (const id of ids) if (!out.has(id.toHexString())) out.set(id.toHexString(), MISSING_RX);
  return out;
}

/**
 * The orders attached to Rx `rxId` in one of `statuses`, oldest first (`rxId_status`), with
 * `session` read in its transaction: the staff decision cascades onto them (`admin/rx-review.ts`).
 */
export async function listOrdersForRx(
  rxId: ObjectId,
  statuses: readonly OrderStatus[],
  session?: ClientSession,
): Promise<OrderDoc[]> {
  return (await orders())
    .find({ rxId, status: { $in: [...statuses] } }, { session })
    .sort({ createdAt: 1, _id: 1 })
    .toArray();
}

const MISSING_RX: RxSnapshot = Object.freeze({
  status: "rejected",
  rxDate: null,
  validUntil: null,
});

/**
 * The validity fields of the Rx `rxId`, or null when no Rx is attached. A missing record (deleted,
 * or an id that never existed) reads as rejected, so a guard on it fails closed. With `session`
 * the read is part of that transaction.
 */
export async function getRxSnapshot(
  rxId: ObjectId | null,
  session?: ClientSession,
): Promise<RxSnapshot | null> {
  if (rxId === null) return null;
  const rx = await (
    await getDb()
  )
    .collection<RxDoc>(PRESCRIPTIONS_COLLECTION)
    .findOne(
      { _id: rxId },
      { projection: { _id: 0, status: 1, rxDate: 1, validUntil: 1 }, session },
    );
  return rx ? { status: rx.status, rxDate: rx.rxDate, validUntil: rx.validUntil } : MISSING_RX;
}

/**
 * Why an order was cancelled: the customer's reason codes, the three the system uses
 * (`superseded`: a newer placement of the same cart replaced it unpaid), the staff codes
 * (`admin/rules.ts` `STAFF_CANCEL_CODES`), `rto`, a shipped order the courier returned to sender
 * (staff "Returned to sender", `LATE_CANCEL_REASON`), and `prescription_rejected`
 * (`RX_REJECTED_CANCEL_REASON`).
 */
export const CANCEL_CODES = [
  ...CANCEL_REASONS,
  "payment_not_completed",
  "prescription_not_approved",
  "superseded",
  ...STAFF_CANCEL_CODES,
  LATE_CANCEL_REASON.shipped,
  RX_REJECTED_CANCEL_REASON,
] as const;

/**
 * The events `applyTransition` takes: `transition()`'s, with each payload the store persists
 * (ruling, O2 review). Parsed inside `applyTransition`; a missing, extra or malformed field throws
 * before any read. Shape only: blank AWB, courier or hold reason stay `transition()`'s refusals.
 */
export const OrderStoreEvent = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("payment_captured"),
    paymentId: z.string().regex(/^pay_[A-Za-z0-9_-]{1,60}$/),
    paidAt: z.date(),
  }),
  z.strictObject({ type: z.literal("confirm") }),
  z.strictObject({ type: z.literal("hold"), reason: z.string().max(500) }),
  z.strictObject({ type: z.literal("pack") }),
  z.strictObject({
    type: z.literal("ship"),
    awb: z.string().max(64),
    courier: z.string().max(64),
    trackingUrl: z
      .url({ protocol: /^https$/ })
      .max(500)
      .optional(),
  }),
  /** `codCollectedAt` only on a COD order. */
  z.strictObject({ type: z.literal("deliver"), codCollectedAt: z.date().optional() }),
  z.strictObject({
    type: z.literal("cancel"),
    reason: z.enum(CANCEL_CODES),
    /** Shown only to the customer and staff; never logged, audited or put in history. */
    note: plainText(1, CANCEL_NOTE_MAX).nullable().optional(),
  }),
]);
export type OrderStoreEvent = z.infer<typeof OrderStoreEvent>;

/**
 * What an event writes besides the status, built here and never by the caller: a capture marks
 * the order paid (the only write of `payment.status: "paid"` outside `unflag_refund`), a ship
 * stores the AWB `transition()` checked, a cancel records the authorised actor.
 */
function eventSet(order: OrderDoc, event: OrderStoreEvent, by: Actor): Record<string, unknown> {
  switch (event.type) {
    case "payment_captured":
      return {
        "payment.status": "paid",
        "payment.paymentId": event.paymentId,
        "payment.paidAt": event.paidAt,
        // A paid order must leave the staff's blocked-check queue in the same write.
        ...(order.payment.checkBlocked
          ? { "payment.checkBlocked": false, "payment.checkErrors": 0 }
          : {}),
      };
    case "ship":
      return {
        shipment: {
          courier: event.courier.trim(),
          awb: event.awb.trim(),
          trackingUrl: event.trackingUrl ?? null,
        },
      };
    case "deliver":
      if (event.codCollectedAt === undefined) return {};
      if (order.payment.method !== "cod") {
        throw new Error("applyTransition: codCollectedAt is for a COD order only");
      }
      return { "payment.codCollectedAt": event.codCollectedAt };
    case "cancel":
      return { cancel: { reason: event.reason, note: event.note ?? null, by } };
    default:
      return {};
  }
}

function effectSet(order: OrderDoc, effects: readonly OrderEffect[]): Record<string, unknown> {
  const set: Record<string, unknown> = {};
  if (effects.includes("flag_refund") || effects.includes("refund")) {
    set["payment.status"] = "refund_pending";
    if (order.payment.refund === null) {
      set["payment.refund"] = { id: null, claimUntil: null, requestedAt: null, processedAt: null };
    }
  }
  if (effects.includes("unflag_refund")) set["payment.status"] = "paid";
  return set;
}

/**
 * The events that read the attached Rx under its lock: `transition()`'s confirm, pack and ship
 * judge it, and `payment_captured` cancels the order it places when the Rx reads rejected.
 */
const RX_LOCKED_EVENTS: ReadonlySet<OrderStoreEvent["type"]> = new Set([
  "confirm",
  "pack",
  "ship",
  "payment_captured",
]);

/**
 * The Rx snapshot a transition decides on, inside its transaction. For an event that judges the
 * Rx, the read and a lock are one write (`$inc: { lockRev: 1 }`), so the Rx is in the
 * transaction's write set: a review that commits before this transaction does conflicts with it,
 * and the driver's retry decides again on the new state. A missing Rx reads as rejected.
 */
async function rxForDecision(
  rxId: ObjectId | null,
  type: OrderStoreEvent["type"],
  session: ClientSession,
): Promise<RxSnapshot> {
  if (rxId === null) return MISSING_RX;
  if (!RX_LOCKED_EVENTS.has(type)) return (await getRxSnapshot(rxId, session)) ?? MISSING_RX;
  return lockRx(rxId, session);
}

/**
 * Reads the Rx `rxId` and bumps its `lockRev` in one write, in `session`'s transaction, so the Rx
 * is in that transaction's write set: a review committing concurrently is a write conflict, and
 * the driver's retry of the loser sees the winner's state. A missing Rx reads as rejected.
 */
export async function lockRx(rxId: ObjectId, session: ClientSession): Promise<RxSnapshot> {
  const rx = await (await getDb()).collection<RxDoc>(PRESCRIPTIONS_COLLECTION).findOneAndUpdate(
    { _id: rxId },
    { $inc: { lockRev: 1 } },
    {
      session,
      returnDocument: "after",
      projection: { _id: 0, status: 1, rxDate: 1, validUntil: 1 },
    },
  );
  return rx ? { status: rx.status, rxDate: rx.rxDate, validUntil: rx.validUntil } : MISSING_RX;
}

/** Aborts our own transaction on a refusal, so nothing it wrote (the Rx lock) is kept. */
class Refused extends Error {
  constructor(readonly code: TransitionErrorCode) {
    super(code);
  }
}

export type ApplyTransitionResult =
  | { ok: true; order: OrderDoc; effects: OrderEffect[] }
  | { ok: false; error: TransitionErrorCode | "conflict" };

/**
 * Persists one `transition()` of `order` (as the caller read it), all inside one transaction (its
 * own `withTransaction`, or the caller's `session`, which the caller commits):
 *
 * 0. `event` is parsed (`OrderStoreEvent`); a bad payload, a `codCollectedAt` on a prepaid order or
 *    a `session` with no open transaction throws before any read.
 * 1. The attached Rx is read with the session, and `transition()` decides there. A revocation that
 *    committed first is seen and refuses the change (`rx_not_valid`); a refusal writes nothing.
 *    For confirm, pack and ship the read is also a lock (`rxForDecision`), so a revocation that
 *    commits before this transaction does is a write conflict, and the driver's retry decides
 *    afresh. In our own transaction a refusal aborts it; in a caller's, the lock stays with it.
 * 2. A `findOneAndUpdate` conditional on `{ _id, status, rev }` as read sets the status, the
 *    event's fields (`eventSet`) and the effects' payment fields (which win), pushes the history
 *    entry and `$inc`s `rev`. Of two concurrent transitions of one order exactly one matches; the
 *    other is `conflict` (re-read and decide again).
 * 3. The `order.status` audit row, in the same session: a failed audit write aborts the change.
 * 4. The change's customer message, if it makes one (`enqueueOrderNotifications`), enqueued in the
 *    same session: a failed enqueue aborts the change too, so a message exists iff it committed.
 *
 * Without `session`, `effects` are those of the run that committed, returned once, after the
 * commit. With `session` the caller owns the commit: the result and its `effects` are provisional
 * and valid only once the caller's commit succeeds, so act on them after the caller's
 * `withTransaction` returns, never inside its callback, which the driver may run again. An
 * unknown commit result is rethrown, never compensated: the change may have landed, and the
 * `refund_pending` state it leaves is what the cron acts on, so lost effects are recovered from
 * the order itself.
 */
export async function applyTransition(i: {
  order: OrderDoc;
  event: OrderStoreEvent;
  by: Actor;
  actor: AuditEntry["actor"];
  now: Date;
  session?: ClientSession;
}): Promise<ApplyTransitionResult> {
  const { order, now } = i;
  const parsed = OrderStoreEvent.parse(i.event);
  eventSet(order, parsed, i.by); // throws on a payload the order cannot take, before any read
  if (i.session && !i.session.inTransaction()) {
    // Outside a transaction the update and the audit row would commit separately.
    throw new Error("applyTransition: the session has no open transaction");
  }

  const run = async (session: ClientSession): Promise<ApplyTransitionResult> => {
    const rx = order.rxRequired ? await rxForDecision(order.rxId, parsed.type, session) : null;
    // An unpaid order ended by anyone but its customer while its Rx is rejected (the decision could
    // not check its payment, so it left it): whatever reason was given (the cron's expiry, a staff
    // choice, a re-order that supersedes it), the rejection is the reason, and the customer is told.
    const event: OrderStoreEvent =
      parsed.type === "cancel" &&
      order.status === "pending_payment" &&
      i.by !== "customer" &&
      rx?.status === "rejected"
        ? { ...parsed, reason: RX_REJECTED_CANCEL_REASON }
        : parsed;
    const fields = eventSet(order, event, i.by);
    const decided = transition(
      {
        status: order.status,
        createdAt: order.createdAt,
        paymentMethod: order.payment.method,
        paymentStatus: order.payment.status,
        rx,
      },
      event,
      { at: now, by: i.by },
    );
    // A refusal writes nothing: in our own transaction it aborts, so the Rx lock is undone too.
    if (!decided.ok) {
      if (i.session) return decided;
      throw new Refused(decided.error);
    }
    const { to, entry, effects } = decided;
    const updated = await (
      await orders()
    ).findOneAndUpdate(
      { _id: order._id, status: order.status, rev: order.rev },
      {
        $set: { status: to, updatedAt: now, ...fields, ...effectSet(order, effects) },
        $push: { statusHistory: entry },
        $inc: { rev: 1 },
      },
      { returnDocument: "after", session },
    );
    if (!updated) return { ok: false, error: "conflict" };
    await appendAudit(
      {
        at: now,
        action: "order.status",
        actor: i.actor,
        target: { type: "order", id: order._id.toHexString() },
        meta: { from: order.status, to, by: i.by },
      },
      { session },
    );
    // A payment captured on a rejected Rx: the order it placed is cancelled at once, in this
    // transaction, with its refund due, so it never sits `placed` on a rejected Rx. The customer
    // gets that one message, not "order received" as well.
    if (event.type === "payment_captured" && rx?.status === "rejected") {
      const ended = await cancelForRejectedRx(updated, i.actor, now, session);
      return { ok: true, order: ended.order, effects: [...effects, ...ended.effects] };
    }
    await enqueueOrderNotifications({ order: updated, from: order.status, now, session });
    return { ok: true, order: updated, effects };
  };

  if (i.session) return run(i.session);
  try {
    return await withTransaction(run);
  } catch (e) {
    if (e instanceof Refused) return { ok: false, error: e.code };
    throw e;
  }
}

/**
 * Cancels `order` (just made `placed`, in `session`'s transaction) because its Rx reads rejected:
 * `cancel` by `system` with `RX_REJECTED_CANCEL_REASON`, through `applyTransition`, so it writes
 * its own `order.status` row and `rx_rejected` message. A paid order's `refund` effect is the
 * caller's to run after the commit (`executeRefund`); the cron finishes it otherwise. Throws if
 * the cancel is refused or conflicts (nothing of the caller's transaction then commits): a
 * `placed` order always has a cancel edge.
 */
export async function cancelForRejectedRx(
  order: OrderDoc,
  actor: AuditEntry["actor"],
  now: Date,
  session: ClientSession,
): Promise<{ order: OrderDoc; effects: OrderEffect[] }> {
  const res = await applyTransition({
    order,
    event: { type: "cancel", reason: RX_REJECTED_CANCEL_REASON },
    by: "system",
    actor,
    now,
    session,
  });
  if (!res.ok) throw new Error(`cancelForRejectedRx: ${res.error}`);
  return { order: res.order, effects: res.effects };
}

// ── placement (O6) ──

/**
 * The user's `pending_payment` orders placed from cart revision `cartRev`, in `session`'s
 * transaction (a placement supersedes them, `place.ts`).
 */
export async function listUnpaidForCartRev(
  userId: ObjectId,
  cartRev: number,
  session?: ClientSession,
): Promise<OrderDoc[]> {
  return (await orders())
    .find({ userId, cartRev, status: "pending_payment" }, session ? { session } : {})
    .toArray();
}

/**
 * Links a prepaid `pending_payment` order to its gateway order, once: only while none is stored,
 * with `$inc: { rev: 1 }`. Null when one is already stored or the order has left
 * `pending_payment` (re-read to see which).
 */
export async function setGatewayOrderId(
  id: ObjectId,
  gatewayOrderId: string,
  now: Date,
): Promise<OrderDoc | null> {
  return (await orders()).findOneAndUpdate(
    {
      _id: id,
      status: "pending_payment",
      "payment.method": "prepaid",
      "payment.gatewayOrderId": null,
    },
    { $set: { "payment.gatewayOrderId": gatewayOrderId, updatedAt: now }, $inc: { rev: 1 } },
    { returnDocument: "after" },
  );
}

// ── refunds (O9) ──
// The writes behind `executeRefund` and the refund webhook and cron (`refunds.ts` orchestrates
// them). Each is conditional, `$inc`s `rev` and sets `updatedAt`, like every order write.

// A refund event names the gateway payment, not our order. Partial: an unpaid order has none;
// lookups carry `$type: "string"`.
registerIndexes(ORDERS_COLLECTION, [
  {
    key: { "payment.paymentId": 1 },
    name: "payment_paymentId",
    partialFilterExpression: { "payment.paymentId": { $type: "string" } },
  },
]);

const SYSTEM_ACTOR: AuditEntry["actor"] = { type: "system" };

/**
 * An order whose refund is owed: cancelled, or delivered with an approved return (the order stays
 * `delivered`; its money goes back like a cancel's). Written as an `$and` member, never a bare
 * `$or` key, so it can be spread next to another `$or` (`listDueRefunds`' lease filter).
 */
const REFUND_OWED = {
  $or: [
    { status: "cancelled" as const },
    { status: "delivered" as const, "return.status": "approved" as const },
  ],
};

/**
 * An order whose refund is due and not yet requested: `REFUND_OWED`, `refund_pending`, paid
 * through the gateway, no refund id, not blocked (`blockRefund`). A held order with
 * `refund_pending` is not due (F16): its refund waits for the cancel.
 */
const DUE_REFUND = {
  $and: [REFUND_OWED],
  "payment.status": "refund_pending" as const,
  "payment.paymentId": { $type: "string" as const },
  "payment.refund": { $type: "object" as const },
  "payment.refund.id": null,
  "payment.refund.blocked": null,
};
const refundDue = (orderId: ObjectId) => ({ _id: orderId, ...DUE_REFUND });

export type RefundClaim =
  { ok: true; order: OrderDoc; claimUntil: Date } | { ok: false; reason: "not_due" | "busy" };

/**
 * Takes the refund lease of a due order: one conditional update that sets
 * `payment.refund.claimUntil` to `now + leaseMs` when it is unset or has expired, so of
 * concurrent callers exactly one gets `ok` and may call the gateway. A miss is `busy` when the
 * refund is due but leased, else `not_due`.
 */
export async function claimRefund(i: {
  orderId: ObjectId;
  now: Date;
  leaseMs: number;
}): Promise<RefundClaim> {
  const claimUntil = new Date(i.now.getTime() + i.leaseMs);
  const col = await orders();
  const order = await col.findOneAndUpdate(
    {
      ...refundDue(i.orderId),
      $or: [
        { "payment.refund.claimUntil": null },
        { "payment.refund.claimUntil": { $lte: i.now } },
      ],
    },
    { $set: { "payment.refund.claimUntil": claimUntil, updatedAt: i.now }, $inc: { rev: 1 } },
    { returnDocument: "after" },
  );
  if (order) return { ok: true, order, claimUntil };
  const due = await col.countDocuments(refundDue(i.orderId), { limit: 1 });
  return { ok: false, reason: due > 0 ? "busy" : "not_due" };
}

/**
 * Records the gateway's answer to the claim holder's refund, in one transaction with its audit
 * rows: `refund.id`, `requestedAt`, the lease cleared and `refund.requested`; a `processed`
 * answer also marks the order `refunded` with `refund.processed` and enqueues the `refunded`
 * message (`enqueueRefunded`). Conditional on the lease still being `claimUntil`, so a caller
 * whose lease expired and was taken over writes nothing (false); the taker gets the same refund
 * back from the gateway (receipt) and records it.
 */
export async function recordRefundRequested(i: {
  orderId: ObjectId;
  claimUntil: Date;
  refundId: string;
  processed: boolean;
  amountPaise: number;
  now: Date;
}): Promise<boolean> {
  const set: Record<string, unknown> = {
    "payment.refund.id": i.refundId,
    "payment.refund.requestedAt": i.now,
    "payment.refund.claimUntil": null,
    updatedAt: i.now,
  };
  if (i.processed) {
    set["payment.status"] = "refunded";
    set["payment.refund.processedAt"] = i.now;
  }
  const target = { type: "order", id: i.orderId.toHexString() };
  return withTransaction(async (session) => {
    const updated = await (
      await orders()
    ).findOneAndUpdate(
      { ...refundDue(i.orderId), "payment.refund.claimUntil": i.claimUntil },
      { $set: set, $inc: { rev: 1 } },
      { session, returnDocument: "after" },
    );
    if (!updated) return false;
    const meta = { amountPaise: i.amountPaise };
    await appendAudit(
      { at: i.now, action: "refund.requested", actor: SYSTEM_ACTOR, target, meta },
      { session },
    );
    if (i.processed) {
      await appendAudit(
        { at: i.now, action: "refund.processed", actor: SYSTEM_ACTOR, target, meta },
        { session },
      );
      await enqueueRefunded({ order: updated, now: i.now, session });
    }
    return true;
  });
}

/** Why a refund attempt failed with no refund made: a gateway code, or a `failed` answer. */
/** Why a refund attempt was released for retry: a transient lookup error, or a `failed` answer. */
export type RefundFailure = "unavailable" | "refund_failed";

/** Why a refund is blocked for staff: a permanent refusal, or an amount we cannot explain. */
export type RefundBlock = "amount_mismatch" | "already_refunded" | "rejected" | "payments_disabled";

/**
 * Gives the lease back after the gateway refused or failed, if it is still ours and unrecorded,
 * with the `refund.failed` row (meta: amount and `reason`) in the same transaction.
 */
export async function releaseRefundClaim(i: {
  orderId: ObjectId;
  claimUntil: Date;
  amountPaise: number;
  reason: RefundFailure;
  now: Date;
}): Promise<boolean> {
  return withTransaction(async (session) => {
    const res = await (
      await orders()
    ).updateOne(
      { _id: i.orderId, "payment.refund.id": null, "payment.refund.claimUntil": i.claimUntil },
      { $set: { "payment.refund.claimUntil": null, updatedAt: i.now }, $inc: { rev: 1 } },
      { session },
    );
    if (res.modifiedCount !== 1) return false;
    await appendAudit(
      {
        at: i.now,
        action: "refund.failed",
        actor: SYSTEM_ACTOR,
        target: { type: "order", id: i.orderId.toHexString() },
        meta: { amountPaise: i.amountPaise, reason: i.reason },
      },
      { session },
    );
    return true;
  });
}

/**
 * Blocks a refund for staff (phase D): sets `payment.refund.blocked` and clears the lease, with
 * a `refund.blocked` row (amount, `reason`, and the gateway `code` or the captured amount) in the
 * same transaction, plus a `refund.mismatch` row for an amount mismatch. A blocked
 * refund is never due again (`refundDue`), so no run retries it. Conditional on the lease still
 * being ours.
 */
export async function blockRefund(
  i: { orderId: ObjectId; claimUntil: Date; amountPaise: number; now: Date } & (
    | { reason: "amount_mismatch"; capturedPaise: number }
    | { reason: Exclude<RefundBlock, "amount_mismatch">; code: string }
  ),
): Promise<boolean> {
  return withTransaction(async (session) => {
    const res = await (
      await orders()
    ).updateOne(
      { _id: i.orderId, "payment.refund.id": null, "payment.refund.claimUntil": i.claimUntil },
      {
        $set: {
          "payment.refund.blocked": i.reason,
          "payment.refund.claimUntil": null,
          updatedAt: i.now,
        },
        $inc: { rev: 1 },
      },
      { session },
    );
    if (res.modifiedCount !== 1) return false;
    const target = { type: "order", id: i.orderId.toHexString() };
    const detail: Record<string, string | number> =
      i.reason === "amount_mismatch" ? { capturedPaise: i.capturedPaise } : { code: i.code };
    await appendAudit(
      {
        at: i.now,
        action: "refund.blocked",
        actor: SYSTEM_ACTOR,
        target,
        meta: { amountPaise: i.amountPaise, reason: i.reason, ...detail },
      },
      { session },
    );
    if (i.reason === "amount_mismatch") {
      await appendAudit(
        {
          at: i.now,
          action: "refund.mismatch",
          actor: SYSTEM_ACTOR,
          target,
          meta: { amountPaise: i.amountPaise, capturedPaise: i.capturedPaise },
        },
        { session },
      );
    }
    return true;
  });
}

/** The order whose requested refund is `refundId` of payment `paymentId`, not yet settled. */
const requestedRefund = (paymentId: string, refundId: string) => ({
  "payment.paymentId": { $eq: paymentId, $type: "string" as const },
  "payment.status": "refund_pending" as const,
  "payment.refund.id": { $eq: refundId },
});

/**
 * Marks the requested refund `refundId` processed: the order `refunded`, `processedAt`, the
 * `refund.processed` row and the `refunded` message, all in the same transaction. False when no
 * order has that refund pending (already refunded, released, or unknown), so a repeat writes
 * nothing.
 */
export async function setRefundProcessed(i: {
  paymentId: string;
  refundId: string;
  now: Date;
}): Promise<boolean> {
  return withTransaction(async (session) => {
    const updated = await (
      await orders()
    ).findOneAndUpdate(
      requestedRefund(i.paymentId, i.refundId),
      {
        $set: {
          "payment.status": "refunded",
          "payment.refund.processedAt": i.now,
          updatedAt: i.now,
        },
        $inc: { rev: 1 },
      },
      { session, returnDocument: "after" },
    );
    if (!updated) return false;
    await appendAudit(
      {
        at: i.now,
        action: "refund.processed",
        actor: SYSTEM_ACTOR,
        target: { type: "order", id: updated._id.toHexString() },
        meta: { amountPaise: updated.totals.payablePaise },
      },
      { session },
    );
    await enqueueRefunded({ order: updated, now: i.now, session });
    return true;
  });
}

/**
 * Forgets the failed refund `refundId` (id, `requestedAt` and the lease cleared), so the order is
 * due again and a later `executeRefund` requests a new one, with the `refund.failed` row
 * (reason `refund_failed`) in the same transaction. False when it is not the order's pending
 * refund.
 */
export async function clearFailedRefund(i: {
  paymentId: string;
  refundId: string;
  now: Date;
}): Promise<boolean> {
  return withTransaction(async (session) => {
    const updated = await (
      await orders()
    ).findOneAndUpdate(
      requestedRefund(i.paymentId, i.refundId),
      {
        $set: {
          "payment.refund.id": null,
          "payment.refund.requestedAt": null,
          "payment.refund.claimUntil": null,
          updatedAt: i.now,
        },
        $inc: { rev: 1 },
      },
      { session, returnDocument: "after" },
    );
    if (!updated) return false;
    await appendAudit(
      {
        at: i.now,
        action: "refund.failed",
        actor: SYSTEM_ACTOR,
        target: { type: "order", id: updated._id.toHexString() },
        meta: { amountPaise: updated.totals.payablePaise, reason: "refund_failed" },
      },
      { session },
    );
    return true;
  });
}

// ── payment (O10) ──

/**
 * A payment captured on an order that was cancelled before it landed (the late-payment race,
 * Review Focus 3): records the payment and makes its refund due (`refund_pending`, an empty
 * `payment.refund`), with the `payment.paid` row (meta: `source`, amount, `late: true`) in the same
 * transaction. Conditional on the order being a cancelled prepaid order holding no payment yet,
 * so of two callers with the same payment one writes and the other gets false (re-read: the
 * order then holds it). `executeRefund` moves the money, after this commits.
 */
export async function setLatePaymentRefund(i: {
  orderId: ObjectId;
  paymentId: string;
  source:
    | "checkout"
    | "webhook"
    | "reconcile"
    | "staff"
    | "customer_cancel"
    | "placement"
    | "rx_rejected";
  amountPaise: number;
  now: Date;
}): Promise<boolean> {
  return withTransaction(async (session) => {
    const res = await (
      await orders()
    ).updateOne(
      {
        _id: i.orderId,
        status: "cancelled",
        "payment.method": "prepaid",
        "payment.paymentId": null,
      },
      {
        $set: {
          "payment.status": "refund_pending",
          "payment.paymentId": i.paymentId,
          "payment.refund": { id: null, claimUntil: null, requestedAt: null, processedAt: null },
          updatedAt: i.now,
        },
        $inc: { rev: 1 },
      },
      { session },
    );
    if (res.modifiedCount !== 1) return false;
    await appendAudit(
      {
        at: i.now,
        action: "payment.paid",
        actor: SYSTEM_ACTOR,
        target: { type: "order", id: i.orderId.toHexString() },
        // `late`: money received on a cancelled order and refunded, never an order paid.
        meta: { source: i.source, amountPaise: i.amountPaise, late: true },
      },
      { session },
    );
    return true;
  });
}

// ── reconcile (O13) ──
// The cron's reads. Each is one bounded batch, oldest first; the cron acts on each order through
// the conditional writes above (`applyTransition`, the refund lease), so overlapping runs are safe.

/**
 * Prepaid `pending_payment` orders created at or before `createdBefore` and not blocked for staff
 * (`checkBlocked`), least recently checked first (never checked counts as oldest), then oldest:
 * orders whose gateway check keeps failing go to the back and cannot fill every batch.
 */
export async function listPendingPayments(i: {
  createdBefore: Date;
  withGatewayOrder: boolean;
  limit: number;
}): Promise<OrderDoc[]> {
  return (await orders())
    .find({
      status: "pending_payment",
      "payment.method": "prepaid",
      "payment.checkBlocked": { $ne: true },
      createdAt: { $lte: i.createdBefore },
      ...(i.withGatewayOrder ? { "payment.gatewayOrderId": { $type: "string" as const } } : {}),
    })
    .sort({ "payment.checkedAt": 1, createdAt: 1, _id: 1 })
    .limit(i.limit)
    .toArray();
}

/** Failed gateway checks in a row after which the cron leaves an unpaid order to staff. */
export const PAYMENT_CHECK_MAX_ERRORS = 6;

/**
 * Records a gateway check of a `pending_payment` order that worked: `checkedAt` stamped, the error
 * count reset. Returns the order as now stored (pass it on to a conditional write), or null when
 * it has left `pending_payment`.
 */
export async function recordPaymentCheck(orderId: ObjectId, now: Date): Promise<OrderDoc | null> {
  return (await orders()).findOneAndUpdate(
    { _id: orderId, status: "pending_payment" },
    {
      $set: { "payment.checkedAt": now, "payment.checkErrors": 0, updatedAt: now },
      $inc: { rev: 1 },
    },
    { returnDocument: "after" },
  );
}

/**
 * Records a failed gateway check: `checkedAt` stamped, so the order rotates; only a `permanent`
 * error (one that will not clear on its own) `$inc`s the error count, so an outage never parks
 * an order. On reaching
 * `PAYMENT_CHECK_MAX_ERRORS` the order is blocked for staff (`checkBlocked`), with one
 * `payment.check_blocked` row (meta: errors and the error `code`) in the same transaction; a
 * blocked order is never listed again. Returns whether this call blocked it.
 */
export async function recordPaymentCheckError(i: {
  orderId: ObjectId;
  code: string;
  permanent: boolean;
  now: Date;
}): Promise<boolean> {
  return withTransaction(async (session) => {
    const col = await orders();
    const updated = await col.findOneAndUpdate(
      { _id: i.orderId, status: "pending_payment", "payment.checkBlocked": { $ne: true } },
      {
        $set: { "payment.checkedAt": i.now, updatedAt: i.now },
        $inc: { "payment.checkErrors": i.permanent ? 1 : 0, rev: 1 },
      },
      { returnDocument: "after", session },
    );
    const errors = updated?.payment.checkErrors ?? 0;
    if (!updated || !i.permanent || errors < PAYMENT_CHECK_MAX_ERRORS) return false;
    await col.updateOne(
      { _id: i.orderId },
      { $set: { "payment.checkBlocked": true }, $inc: { rev: 1 } },
      { session },
    );
    await appendAudit(
      {
        at: i.now,
        action: "payment.check_blocked",
        actor: SYSTEM_ACTOR,
        target: { type: "order", id: i.orderId.toHexString() },
        meta: { errors, code: i.code },
      },
      { session },
    );
    return true;
  });
}

/**
 * Orders whose refund is due (`DUE_REFUND`: cancelled or returned, `refund_pending`, paid, unrequested, not
 * blocked for staff) and whose lease is free at `now`, least recently written first: a failed
 * attempt's write sends it to the back of the queue.
 */
export async function listDueRefunds(i: { now: Date; limit: number }): Promise<OrderDoc[]> {
  return (await orders())
    .find({
      ...DUE_REFUND,
      $or: [
        { "payment.refund.claimUntil": null },
        { "payment.refund.claimUntil": { $lte: i.now } },
      ],
    })
    .sort({ updatedAt: 1, _id: 1 })
    .limit(i.limit)
    .toArray();
}

/**
 * Cancelled or returned orders whose refund was requested at or before `requestedBefore` and is unsettled,
 * least recently polled first (never polled counts as oldest), so refunds the gateway keeps
 * `pending` cannot hold the batch for ever.
 */
export async function listRequestedRefunds(i: {
  requestedBefore: Date;
  limit: number;
}): Promise<OrderDoc[]> {
  return (await orders())
    .find({
      $and: [REFUND_OWED],
      "payment.status": "refund_pending",
      "payment.paymentId": { $type: "string" },
      "payment.refund.id": { $type: "string" },
      "payment.refund.requestedAt": { $lte: i.requestedBefore },
    })
    .sort({ "payment.refund.polledAt": 1, "payment.refund.requestedAt": 1, _id: 1 })
    .limit(i.limit)
    .toArray();
}

/**
 * Records that the cron's poll asked the gateway about the requested refund `refundId` at `now`
 * (`payment.refund.polledAt`), so the next poll takes others first. False when it is no longer
 * the order's pending refund.
 */
export async function stampRefundPolled(i: {
  orderId: ObjectId;
  refundId: string;
  now: Date;
}): Promise<boolean> {
  const res = await (
    await orders()
  ).updateOne(
    {
      _id: i.orderId,
      "payment.status": "refund_pending",
      "payment.refund.id": { $eq: i.refundId },
    },
    { $set: { "payment.refund.polledAt": i.now, updatedAt: i.now }, $inc: { rev: 1 } },
  );
  return res.modifiedCount === 1;
}

/**
 * Prepaid orders cancelled from `pending_payment` (by the cron, the customer or staff, whatever
 * the reason) with no payment and a gateway order, whose cancel (the last history entry) is at
 * or after `cancelledAfter`, not swept since `sweptBefore`, least recently swept first (never
 * swept counts as oldest).
 */
export async function listUnpaidCancels(i: {
  cancelledAfter: Date;
  sweptBefore: Date;
  limit: number;
}): Promise<OrderDoc[]> {
  return (await orders())
    .find({
      status: "cancelled",
      "payment.method": "prepaid",
      "payment.paymentId": null,
      "payment.gatewayOrderId": { $type: "string" },
      $or: [{ "payment.sweptAt": null }, { "payment.sweptAt": { $lte: i.sweptBefore } }],
      $expr: {
        $and: [
          { $gte: [{ $last: "$statusHistory.at" }, i.cancelledAfter] },
          { $eq: [{ $last: "$statusHistory.from" }, "pending_payment"] },
        ],
      },
    })
    .sort({ "payment.sweptAt": 1, updatedAt: 1, _id: 1 })
    .limit(i.limit)
    .toArray();
}

/**
 * Claims one sweep of a cancel from `pending_payment`: stamps `payment.sweptAt` only while it still holds the
 * value the caller read and the order still has no payment, so of two overlapping runs one
 * checks the gateway. False when another run got there first or a payment was recorded.
 */
export async function stampSwept(order: OrderDoc, now: Date): Promise<boolean> {
  const res = await (
    await orders()
  ).updateOne(
    {
      _id: order._id,
      status: "cancelled",
      "payment.paymentId": null,
      "payment.sweptAt": order.payment.sweptAt ?? null,
    },
    { $set: { "payment.sweptAt": now, updatedAt: now }, $inc: { rev: 1 } },
  );
  return res.modifiedCount === 1;
}

/**
 * `on_hold` orders whose last history entry (the hold) is at or before `heldBefore`, least
 * recently written first. Timed by the history, not `updatedAt`, which other writes move.
 */
export async function listStaleHolds(i: { heldBefore: Date; limit: number }): Promise<OrderDoc[]> {
  return (await orders())
    .find({
      status: "on_hold",
      "statusHistory.0": { $exists: true },
      $expr: { $lte: [{ $last: "$statusHistory.at" }, i.heldBefore] },
    })
    .sort({ updatedAt: 1, _id: 1 })
    .limit(i.limit)
    .toArray();
}

// ── staff payment queues (D8) ──
// Writes of the staff's queue actions: each is conditional on `{ _id, rev }` as the screen read
// it, `$inc`s `rev`, and commits with its audit row (ruling R2: store functions, not a second
// writer). Null when nothing matched; the caller re-reads to see why.

/**
 * Releases an order the cron blocked after repeated failed gateway checks: `checkBlocked` false
 * and `checkErrors` 0, so reconcile checks it again, with the `payment.check_resolved` row
 * (`meta { action: "released" }`). Conditional on `rev`, `pending_payment` and `checkBlocked`.
 */
export async function clearPaymentCheckBlock(i: {
  orderId: ObjectId;
  rev: number;
  now: Date;
  actor: AuditEntry["actor"];
}): Promise<OrderDoc | null> {
  return withTransaction(async (session) => {
    const updated = await (
      await orders()
    ).findOneAndUpdate(
      {
        _id: i.orderId,
        rev: i.rev,
        status: "pending_payment",
        "payment.checkBlocked": true,
      },
      {
        $set: { "payment.checkBlocked": false, "payment.checkErrors": 0, updatedAt: i.now },
        $inc: { rev: 1 },
      },
      { returnDocument: "after", session },
    );
    if (!updated) return null;
    await appendAudit(
      {
        at: i.now,
        action: "payment.check_resolved",
        actor: i.actor,
        target: { type: "order", id: i.orderId.toHexString() },
        meta: { action: "released" },
      },
      { session },
    );
    return updated;
  });
}

/** The refund blocks staff may retry: a refusal that may clear (a gateway fault or a switch). */
const RETRYABLE_BLOCKS: readonly RefundBlock[] = ["rejected", "payments_disabled"];
/** The blocks a refund made by hand in the gateway dashboard resolves. */
const EXTERNAL_BLOCKS: readonly RefundBlock[] = ["already_refunded", "amount_mismatch"];

/**
 * Makes a `rejected` or `payments_disabled` refund due again (`payment.refund.blocked` null) so
 * `executeRefund` may try it, with the `refund.retry` row (`meta { reason }`, the block lifted).
 * Conditional on `rev` and on that block; an `already_refunded` or `amount_mismatch` one is never
 * unblocked here, since asking the gateway again could refund twice. It touches no other field, so
 * whatever the due-refund filter requires (`DUE_REFUND`, widened by returns) is left as it was.
 */
export async function unblockRefund(i: {
  orderId: ObjectId;
  rev: number;
  now: Date;
  actor: AuditEntry["actor"];
}): Promise<OrderDoc | null> {
  return withTransaction(async (session) => {
    const col = await orders();
    const match = {
      _id: i.orderId,
      rev: i.rev,
      "payment.refund.blocked": { $in: [...RETRYABLE_BLOCKS] },
    };
    const before = await col.findOne(match, { session });
    if (!before) return null;
    const updated = await col.findOneAndUpdate(
      match,
      { $set: { "payment.refund.blocked": null, updatedAt: i.now }, $inc: { rev: 1 } },
      { returnDocument: "after", session },
    );
    if (!updated) return null;
    await appendAudit(
      {
        at: i.now,
        action: "refund.retry",
        actor: i.actor,
        target: { type: "order", id: i.orderId.toHexString() },
        meta: { reason: before.payment.refund?.blocked ?? null },
      },
      { session },
    );
    return updated;
  });
}

/**
 * Records that staff refunded a blocked `already_refunded` or `amount_mismatch` order in the
 * gateway dashboard: `payment.status` `refunded`, the refund's `id` and `processedAt`, the block
 * cleared, the `refund.resolved` row (`meta { reason, amountPaise, totalPaise }`: the block, the
 * amount the gateway reports refunded, and the order's total) and the `refunded` message (`enqueueRefunded`), all in one transaction. Conditional on
 * `rev`, the block and `refund_pending`, so of two callers exactly one writes. The caller has
 * checked at the gateway that the payment is refunded; nothing here moves money.
 */
export async function setRefundedExternally(i: {
  orderId: ObjectId;
  rev: number;
  refundId: string;
  /** What the gateway reports refunded for the payment (the caller checked it). */
  refundedPaise: number;
  now: Date;
  actor: AuditEntry["actor"];
}): Promise<OrderDoc | null> {
  return withTransaction(async (session) => {
    const col = await orders();
    const match = {
      _id: i.orderId,
      rev: i.rev,
      "payment.status": "refund_pending" as const,
      "payment.refund.blocked": { $in: [...EXTERNAL_BLOCKS] },
    };
    const before = await col.findOne(match, { session });
    if (!before) return null;
    const updated = await col.findOneAndUpdate(
      match,
      {
        $set: {
          "payment.status": "refunded",
          "payment.refund.id": i.refundId,
          "payment.refund.processedAt": i.now,
          "payment.refund.blocked": null,
          updatedAt: i.now,
        },
        $inc: { rev: 1 },
      },
      { returnDocument: "after", session },
    );
    if (!updated) return null;
    await appendAudit(
      {
        at: i.now,
        action: "refund.resolved",
        actor: i.actor,
        target: { type: "order", id: i.orderId.toHexString() },
        meta: {
          reason: before.payment.refund?.blocked ?? null,
          amountPaise: i.refundedPaise,
          totalPaise: updated.totals.payablePaise,
        },
      },
      { session },
    );
    await enqueueRefunded({ order: updated, now: i.now, session });
    return updated;
  });
}

// ── staff COD cash (D6) ──

/**
 * Records that the courier's cash for a delivered COD order reached us (`payment.codCollectedAt`),
 * in one transaction with its `order.cod_collected` audit row. Conditional on `{ _id, rev }` as
 * read, still `delivered`, COD and not yet collected, and `$inc`s `rev`, so of two concurrent
 * callers exactly one writes. Null when nothing matched (re-read to see why); no status change,
 * so no customer message.
 */
export async function recordCodCollected(i: {
  orderId: ObjectId;
  rev: number;
  now: Date;
  actor: AuditEntry["actor"];
}): Promise<OrderDoc | null> {
  return withTransaction(async (session) => {
    const updated = await (
      await orders()
    ).findOneAndUpdate(
      {
        _id: i.orderId,
        rev: i.rev,
        status: "delivered",
        "payment.method": "cod",
        "payment.codCollectedAt": null,
      },
      { $set: { "payment.codCollectedAt": i.now, updatedAt: i.now }, $inc: { rev: 1 } },
      { returnDocument: "after", session },
    );
    if (!updated) return null;
    await appendAudit(
      {
        at: i.now,
        action: "order.cod_collected",
        actor: i.actor,
        target: { type: "order", id: i.orderId.toHexString() },
      },
      { session },
    );
    return updated;
  });
}

// ── staff returns (D9) ──

/**
 * Opens a return on a delivered order, in one transaction with its `return.open` row (meta
 * `{ reason }`; the note is never audited). Conditional on `{ _id, rev }` as read, `delivered` and
 * no return yet, and `$inc`s `rev`, so of two callers exactly one writes. Null when nothing
 * matched (re-read to see why). The caller has checked the window; no status change, no message.
 *
 * H16 m13: the transaction also writes the customer's cart document (`fenceUserCart`), the write a
 * privacy erase makes too, so the two conflict instead of both committing, and it answers
 * `"customer_erased"` (writing nothing) when the customer is gone, so a return is never opened on
 * an erased customer's order, whose cash-back would have no account behind it.
 */
export async function openReturn(i: {
  orderId: ObjectId;
  rev: number;
  reason: ReturnReason;
  reportedAt: Date;
  note: string | null;
  now: Date;
  actor: Extract<AuditEntry["actor"], { type: "user" }>;
}): Promise<OrderDoc | null | "customer_erased"> {
  try {
    return await openReturnTx(i);
  } catch (e) {
    if (e instanceof CustomerErased) return "customer_erased";
    throw e;
  }
}

/** Thrown inside `openReturn`'s transaction to abort it when the customer has been erased. */
class CustomerErased extends Error {
  constructor() {
    super("customer erased");
    this.name = "CustomerErased";
  }
}

function openReturnTx(i: Parameters<typeof openReturn>[0]): Promise<OrderDoc | null> {
  return withTransaction(async (session) => {
    const ret: OrderReturn = {
      reason: i.reason,
      reportedAt: i.reportedAt,
      openedAt: i.now,
      openedBy: i.actor.userId,
      status: "open",
      decidedAt: null,
      decidedBy: null,
      settlement: null,
      note: i.note,
      settledAt: null,
      settledBy: null,
    };
    const updated = await (
      await orders()
    ).findOneAndUpdate(
      { _id: i.orderId, rev: i.rev, status: "delivered", return: { $exists: false } },
      { $set: { return: ret, updatedAt: i.now }, $inc: { rev: 1 } },
      { returnDocument: "after", session },
    );
    if (!updated) return null;
    await fenceUserCart(updated.userId, i.now, session);
    const db = await getDb();
    const user = await db
      .collection(USERS_COLLECTION)
      .findOne({ _id: updated.userId }, { session, projection: { _id: 1 } });
    if (!user) throw new CustomerErased();
    await appendAudit(
      {
        at: i.now,
        action: "return.open",
        actor: i.actor,
        target: { type: "order", id: i.orderId.toHexString() },
        meta: { reason: i.reason, reportedAt: i.reportedAt.toISOString() },
      },
      { session },
    );
    return updated;
  });
}

/**
 * Decides the open return of a delivered order, in one transaction with its `return.decide` row
 * (meta `{ decision, settlement }`). Conditional on `{ _id, rev }`, `delivered` and
 * `return.status: "open"`. Approving a paid prepaid order also makes its refund due
 * (`payment.status` `refund_pending`, an empty `payment.refund`, settlement `gateway`); approving a
 * COD order settles `offline` and leaves the payment alone; rejecting changes no money.
 * Approving a prepaid order that is not `paid` is null (fail closed). Nothing here moves money:
 * `executeRefund` does, after this commit. Null when nothing matched.
 */
export async function decideReturn(i: {
  orderId: ObjectId;
  rev: number;
  decision: "approve" | "reject";
  now: Date;
  actor: Extract<AuditEntry["actor"], { type: "user" }>;
}): Promise<OrderDoc | null> {
  return withTransaction(async (session) => {
    const col = await orders();
    const match = {
      _id: i.orderId,
      rev: i.rev,
      status: "delivered" as const,
      "return.status": "open" as const,
    };
    const before = await col.findOne(match, { session });
    if (!before) return null;
    const approve = i.decision === "approve";
    const { method, status, paymentId } = before.payment;
    // Fail closed: approving a prepaid order whose payment is not `paid` would record an approval
    // that moves no money.
    if (approve && method !== "cod" && !(status === "paid" && paymentId !== null)) return null;
    const settlement: OrderReturn["settlement"] = !approve
      ? null
      : method === "cod"
        ? "offline"
        : "gateway";
    const set: Record<string, unknown> = {
      "return.status": approve ? "approved" : "rejected",
      "return.decidedAt": i.now,
      "return.decidedBy": i.actor.userId,
      "return.settlement": settlement,
      updatedAt: i.now,
    };
    if (settlement === "gateway") {
      set["payment.status"] = "refund_pending";
      set["payment.refund"] = { id: null, claimUntil: null, requestedAt: null, processedAt: null };
    }
    const updated = await col.findOneAndUpdate(
      match,
      { $set: set, $inc: { rev: 1 } },
      { returnDocument: "after", session },
    );
    if (!updated) return null;
    await appendAudit(
      {
        at: i.now,
        action: "return.decide",
        actor: i.actor,
        target: { type: "order", id: i.orderId.toHexString() },
        meta: { decision: i.decision, settlement },
      },
      { session },
    );
    return updated;
  });
}

/**
 * Records that staff handed the cash back for an approved COD return (`return.settledAt`,
 * `settledBy`), in one transaction with its `return.settle` row (meta `{ settlement }`). Conditional
 * on `{ _id, rev }`, `delivered`, an approved `offline` return not yet settled, and `$inc`s `rev`,
 * so of two callers exactly one writes. Null when nothing matched (re-read to see why). No money
 * moves here and no message goes out.
 */
export async function settleReturn(i: {
  orderId: ObjectId;
  rev: number;
  now: Date;
  actor: Extract<AuditEntry["actor"], { type: "user" }>;
}): Promise<OrderDoc | null> {
  return withTransaction(async (session) => {
    const updated = await (
      await orders()
    ).findOneAndUpdate(
      { _id: i.orderId, rev: i.rev, status: "delivered", ...COD_CASH_DUE },
      {
        $set: {
          "return.settledAt": i.now,
          "return.settledBy": i.actor.userId,
          updatedAt: i.now,
        },
        $inc: { rev: 1 },
      },
      { returnDocument: "after", session },
    );
    if (!updated) return null;
    await appendAudit(
      {
        at: i.now,
        action: "return.settle",
        actor: i.actor,
        target: { type: "order", id: i.orderId.toHexString() },
        meta: { settlement: "offline" },
      },
      { session },
    );
    return updated;
  });
}

/** Delivered orders whose approved COD return is not yet settled (`returnsCashDue`). */
export async function countReturnsCashDue(): Promise<number> {
  return (await orders()).countDocuments(QUEUE_FILTER.returns_cash_due);
}
