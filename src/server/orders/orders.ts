import type { ClientSession, ObjectId } from "mongodb";
import type { AddressSnapshot } from "../account/addresses.ts";
import type { CartTotals } from "../catalogue/cart-totals.ts";
import { getDb } from "../db/client.ts";
import { registerIndexes } from "../db/indexes.ts";
import { PRESCRIPTIONS_COLLECTION, type RxDoc } from "../prescriptions/prescriptions.ts";
import type { RxSnapshot } from "../prescriptions/validity.ts";
import type { CancelReason, OrderLine } from "./rules.ts";
import type {
  Actor,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  StatusHistoryEntry,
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
 * or an id that never existed) reads as rejected, so a guard on it fails closed.
 */
export async function getRxSnapshot(rxId: ObjectId | null): Promise<RxSnapshot | null> {
  if (rxId === null) return null;
  const rx = await (
    await getDb()
  )
    .collection<RxDoc>(PRESCRIPTIONS_COLLECTION)
    .findOne({ _id: rxId }, { projection: { _id: 0, status: 1, rxDate: 1, validUntil: 1 } });
  return rx ? { status: rx.status, rxDate: rx.rxDate, validUntil: rx.validUntil } : MISSING_RX;
}
