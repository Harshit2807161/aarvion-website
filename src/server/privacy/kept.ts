import type { ClientSession, ObjectId } from "mongodb";
import { getDb } from "../db/client.ts";
import { COD_CASH_DUE, ORDERS_COLLECTION, type OrderDoc } from "../orders/orders.ts";
import { RX_PENDING_RETENTION_MS, RX_RETENTION_MS } from "./inventory.ts";
import { PRESCRIPTIONS_COLLECTION, type RxDoc } from "../prescriptions/prescriptions.ts";

/**
 * What a privacy erase and the retention run must keep (DPDP s.8(7): what other law requires).
 * Provisional until the owner's lawyer confirms it (owner gate G9): orders are the sale record
 * (GST), and a prescription an order references is the dispensing record (Drugs Rules).
 *
 * The one place the "referenced by an order" rule lives, so the erase and retention cannot drift
 * apart. Any order counts, whatever its status. Uses `rxId_status`.
 */
export async function rxReferencedByOrder(
  rxId: ObjectId,
  session?: ClientSession,
): Promise<boolean> {
  const order = await (
    await getDb()
  )
    .collection<OrderDoc>(ORDERS_COLLECTION)
    .findOne({ rxId }, { session, projection: { _id: 1 } });
  return order !== null;
}

/**
 * The oldest eligible prescriptions no order references right now, at most `limit`. The
 * `$lookup` keeps the prescriptions an order references out of the page: most old prescriptions
 * are referenced and stay forever, so reading oldest-first without it would fill every run with
 * records that are kept and never reach the deletable ones behind them. It is a read-only hint:
 * the delete's own transaction (`retention.ts`) decides, with `rxReferencedByOrder`.
 */
export async function unreferencedRxCandidates(limit: number, now: Date) {
  return (await getDb())
    .collection<RxDoc>(PRESCRIPTIONS_COLLECTION)
    .aggregate<Pick<RxDoc, "_id" | "status" | "file">>([
      {
        $match: {
          createdAt: { $lte: new Date(now.getTime() - RX_RETENTION_MS) },
          // Never a prescription that can still be used: an approved one only after its validity
          // ended (`validUntil`, which never exceeds `rxDate` + 6 months, so this is at least as
          // late as `rxEnd`), whatever its age. A prepaid placement does not write the Rx, so the
          // in-transaction check alone cannot fence an order placed on a still-valid one.
          // A pending one waits a day longer than it can be used, for the same reason.
          $or: [
            { status: "rejected" },
            { status: "approved", validUntil: { $lte: now } },
            {
              status: "pending",
              createdAt: { $lte: new Date(now.getTime() - RX_PENDING_RETENTION_MS) },
            },
          ],
        },
      },
      { $sort: { createdAt: 1, _id: 1 } },
      {
        $lookup: {
          from: ORDERS_COLLECTION,
          localField: "_id",
          foreignField: "rxId",
          pipeline: [{ $limit: 1 }, { $project: { _id: 1 } }],
          as: "orders",
        },
      },
      { $match: { orders: { $size: 0 } } },
      { $limit: limit },
      { $project: { _id: 1, status: 1, file: 1 } },
    ])
    .toArray();
}

/** Orders in these states are finished: nothing more can happen to them or to the customer's money. */
export const FINISHED_ORDER_STATUSES = ["delivered", "cancelled"] as const;

/**
 * Whether the user has an order that is not finished: any status but `delivered` or `cancelled`,
 * or one whose refund is still owed (the customer's account is still needed to settle it), or a
 * delivered one with an open return (staff have yet to decide it) or an approved COD return whose
 * cash-back is not yet recorded (`COD_CASH_DUE`). The erase refuses `open_orders` on it. Uses
 * `userId_createdAt_desc`.
 */
export async function hasUnfinishedOrder(
  userId: ObjectId,
  session?: ClientSession,
): Promise<boolean> {
  const order = await (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION).findOne(
    {
      userId,
      $or: [
        { status: { $nin: [...FINISHED_ORDER_STATUSES] } },
        { "payment.status": "refund_pending" },
        { "return.status": "open" },
        COD_CASH_DUE,
      ],
    },
    { session, projection: { _id: 1 } },
  );
  return order !== null;
}
