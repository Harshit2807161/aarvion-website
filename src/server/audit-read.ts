import { getDb } from "./db/client.ts";

/**
 * Read-only access to the audit log, for the staff queues (D8; the audit page, D21, joins them).
 * `appendAudit` stays the only writer: nothing here inserts, updates, deletes or alters the
 * collection, and `audit.test.ts` pins that. There is no function that runs a caller's pipeline:
 * each read has a fixed shape. Server only.
 */

const MISMATCH = "payment.mismatch";
const RESOLVED = "payment.mismatch_resolved";
const REASONS = ["order", "amount", "refunded", "state"];

/** One order and payment whose mismatch is still open (its `payment.mismatch` row, no resolved row). */
export type OpenMismatchGroup = {
  _id: { orderId: string; paymentId: string };
  at: Date;
  meta: { reason: string; source?: string; amountPaise: number; expectedPaise: number };
};

/**
 * The pipeline of both open-mismatch reads, so the list and the count cannot disagree: a
 * `payment.mismatch` row counts only if its meta is well formed (a known reason, a payment id, both
 * amounts) and its target a hex order id; grouped by order and payment, less the groups with a
 * `payment.mismatch_resolved` row. Uses the `action_at` index.
 */
function openGroups() {
  return [
    {
      $match: {
        $or: [
          { action: RESOLVED },
          {
            action: MISMATCH,
            "meta.reason": { $in: REASONS },
            "meta.paymentId": { $type: "string" },
            "meta.amountPaise": { $type: "number" },
            "meta.expectedPaise": { $type: "number" },
            "target.id": { $regex: "^[0-9a-f]{24}$" },
          },
        ],
      },
    },
    {
      $group: {
        _id: { orderId: "$target.id", paymentId: "$meta.paymentId" },
        resolved: { $max: { $cond: [{ $eq: ["$action", RESOLVED] }, 1, 0] } },
        at: { $min: { $cond: [{ $eq: ["$action", MISMATCH] }, "$at", null] } },
        meta: { $min: { $cond: [{ $eq: ["$action", MISMATCH] }, "$meta", null] } },
      },
    },
    { $match: { resolved: 0, at: { $ne: null } } },
  ];
}

/** The open mismatches, oldest first, at most `limit` of them. */
export async function listOpenMismatchGroups(limit: number): Promise<OpenMismatchGroup[]> {
  return (await getDb())
    .collection("audit_logs")
    .aggregate<OpenMismatchGroup>([
      ...openGroups(),
      { $sort: { at: 1, "_id.paymentId": 1 } },
      { $limit: limit },
    ])
    .toArray();
}

/** How many mismatches are open: the same groups as `listOpenMismatchGroups`, uncapped. */
export async function countOpenMismatchGroups(): Promise<number> {
  const [row] = await (
    await getDb()
  )
    .collection("audit_logs")
    .aggregate<{ n: number }>([...openGroups(), { $count: "n" }])
    .toArray();
  return row?.n ?? 0;
}

/** Whether a row with this `dedupeKey` (one per event, `dedupeKey_unique`) exists. */
export async function auditKeyExists(dedupeKey: string): Promise<boolean> {
  const row = await (
    await getDb()
  )
    .collection("audit_logs")
    .findOne({ dedupeKey }, { projection: { _id: 1 } });
  return row !== null;
}
