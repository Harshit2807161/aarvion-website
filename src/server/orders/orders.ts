import type { ClientSession, ObjectId } from "mongodb";
import type { AddressSnapshot } from "../account/addresses.ts";
import { appendAudit, type AuditEntry } from "../audit.ts";
import type { CartTotals } from "../catalogue/cart-totals.ts";
import { getDb } from "../db/client.ts";
import { registerIndexes } from "../db/indexes.ts";
import { withTransaction } from "../db/transaction.ts";
import { PRESCRIPTIONS_COLLECTION, type RxDoc } from "../prescriptions/prescriptions.ts";
import type { RxSnapshot } from "../prescriptions/validity.ts";
import type { CancelReason, OrderLine } from "./rules.ts";
import {
  transition,
  type Actor,
  type OrderEffect,
  type OrderEvent,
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
  // The cron's and the staff queue's scans by status, oldest change first.
  { key: { status: 1, updatedAt: 1 }, name: "status_updatedAt" },
  // Partial: a COD or not-yet-created gateway order has none. Lookups carry `$type: "string"`.
  {
    key: { "payment.gatewayOrderId": 1 },
    name: "payment_gatewayOrderId_unique",
    unique: true,
    partialFilterExpression: { "payment.gatewayOrderId": { $type: "string" } },
  },
  // The orders an Rx is attached to (a pharmacist's rejection holds them, phase D).
  { key: { rxId: 1, status: 1 }, name: "rxId_status" },
]);

export type OrderRefund = {
  id: string | null;
  claimUntil: Date | null;
  requestedAt: Date | null;
  processedAt: Date | null;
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
  };
  cancel: {
    reason: CancelReason | "payment_not_completed" | "prescription_not_approved";
    note: string | null;
    by: Actor;
  } | null;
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

/** The user's orders, newest first. */
export async function listOrdersForUser(userId: ObjectId, limit = 50): Promise<OrderDoc[]> {
  return (await orders()).find({ userId }).sort({ createdAt: -1 }).limit(limit).toArray();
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

/** The events whose guard judges the attached Rx (`transition()`'s confirm, pack and ship). */
const RX_GUARDED_EVENTS: ReadonlySet<OrderEvent["type"]> = new Set(["confirm", "pack", "ship"]);

/**
 * The Rx snapshot a transition decides on, inside its transaction. For an event that judges the
 * Rx, the read and a lock are one write (`$inc: { lockRev: 1 }`), so the Rx is in the
 * transaction's write set: a review that commits before this transaction does conflicts with it,
 * and the driver's retry decides again on the new state. A missing Rx reads as rejected.
 */
async function rxForDecision(
  rxId: ObjectId | null,
  type: OrderEvent["type"],
  session: ClientSession,
): Promise<RxSnapshot> {
  if (rxId === null) return MISSING_RX;
  if (!RX_GUARDED_EVENTS.has(type)) return (await getRxSnapshot(rxId, session)) ?? MISSING_RX;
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
 * 0. A `session` with no open transaction throws before any read.
 * 1. The attached Rx is read with the session, and `transition()` decides there. A revocation that
 *    committed first is seen and refuses the change (`rx_not_valid`); a refusal writes nothing.
 *    For confirm, pack and ship the read is also a lock (`rxForDecision`), so a revocation that
 *    commits before this transaction does is a write conflict, and the driver's retry decides
 *    afresh. In our own transaction a refusal aborts it; in a caller's, the lock stays with it.
 * 2. A `findOneAndUpdate` conditional on `{ _id, status, rev }` as read sets the status and the
 *    effects' payment fields, pushes the history entry and `$inc`s `rev`. Of two concurrent
 *    transitions of one order exactly one matches; the other is `conflict` (re-read and decide
 *    again).
 * 3. The `order.status` audit row, in the same session: a failed audit write aborts the change.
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
  event: OrderEvent;
  by: Actor;
  actor: AuditEntry["actor"];
  now: Date;
  session?: ClientSession;
}): Promise<ApplyTransitionResult> {
  const { order, now } = i;
  const { event } = i;
  if (i.session && !i.session.inTransaction()) {
    // Outside a transaction the update and the audit row would commit separately.
    throw new Error("applyTransition: the session has no open transaction");
  }

  const run = async (session: ClientSession): Promise<ApplyTransitionResult> => {
    const rx = order.rxRequired ? await rxForDecision(order.rxId, event.type, session) : null;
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
        $set: { status: to, updatedAt: now, ...effectSet(order, effects) },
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
