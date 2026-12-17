import type { Filter, ObjectId, Sort } from "mongodb";
import { getDb } from "./db/client.ts";
import type { AuditEntry } from "./audit.ts";

/**
 * Read-only access to the audit log, for the staff queues (D8) and the audit page (D21).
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

/** One audit row as stored (ids and codes only). */
export type AuditRowDoc = AuditEntry & { _id: ObjectId };

/** What the audit page filters by; every field narrows. */
export type AuditRowFilter = {
  action?: AuditEntry["action"];
  targetType?: string;
  targetId?: string;
  /** Only rows strictly before this time. */
  before?: Date;
};

/**
 * One page of the audit trail, newest first (`at`, then `_id`), `limit` rows, and whether older
 * rows remain. Rows that share the last row's `at` all come on this page, so the cursor (`at` of
 * the last row, read with `before`) never skips one: a staff capture writes two rows at one
 * instant. Unfiltered it sorts on `at_id`; a filtered read sorts on `at` alone, which `action_at`
 * and `target_at` carry (a sort on `_id` too would block on the sort), and the rows of one
 * instant are put in `_id` order here.
 */
export async function listAuditRows(
  f: AuditRowFilter,
  limit: number,
): Promise<{ rows: AuditRowDoc[]; more: boolean }> {
  const base: Filter<AuditRowDoc> = {};
  if (f.action) base.action = f.action;
  if (f.targetType) base["target.type"] = f.targetType;
  if (f.targetId) base["target.id"] = f.targetId;
  const db = await getDb();
  const filtered = Object.keys(base).length > 0;
  const order: Sort = filtered ? { at: -1 } : { at: -1, _id: -1 };
  const newest = (a: AuditRowDoc, b: AuditRowDoc) =>
    b.at.getTime() - a.at.getTime() || (a._id.toHexString() < b._id.toHexString() ? 1 : -1);
  const rows = await db
    .collection<AuditRowDoc>("audit_logs")
    .find(f.before ? { ...base, at: { $lt: f.before } } : base)
    .sort(order)
    .limit(limit + 1)
    .toArray();
  if (rows.length <= limit) return { rows: rows.sort(newest), more: false };
  const edge = rows[limit - 1]!.at;
  if (rows[limit]!.at.getTime() < edge.getTime())
    return { rows: rows.slice(0, limit).sort(newest), more: true };
  // The next row ties with the last: take every row at that instant.
  const ties = await db
    .collection<AuditRowDoc>("audit_logs")
    .find({ ...base, at: edge })
    .sort(order)
    .toArray();
  const newer = rows.filter((r) => r.at.getTime() > edge.getTime());
  const older = await db
    .collection<AuditRowDoc>("audit_logs")
    .findOne({ ...base, at: { $lt: edge } }, { projection: { _id: 1 } });
  return { rows: [...newer, ...ties].sort(newest), more: older !== null };
}

/**
 * The staff-made `payment.paid` rows of these orders (hex ids): `{ orderId, at, actor }`. A staff
 * capture writes its `order.status` row with actor `system` and this row with the staff member,
 * in one transaction at one instant, so the audit page reads the pair to show who did it.
 */
export async function listStaffPaidRows(
  orderIds: readonly string[],
): Promise<{ orderId: string; at: Date; actor: AuditEntry["actor"] }[]> {
  if (orderIds.length === 0) return [];
  const rows = await (
    await getDb()
  )
    .collection<AuditRowDoc>("audit_logs")
    .find(
      {
        action: "payment.paid",
        "target.type": "order",
        "target.id": { $in: [...orderIds] },
        "meta.source": "staff",
      },
      { projection: { at: 1, actor: 1, "target.id": 1 } },
    )
    .toArray();
  return rows.map((r) => ({ orderId: r.target!.id, at: r.at, actor: r.actor }));
}
