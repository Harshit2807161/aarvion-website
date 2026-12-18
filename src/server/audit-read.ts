import type { Filter, ObjectId } from "mongodb";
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
  /** Only rows older than this row in the page order (`at` desc, then `_id` desc). */
  after?: { at: Date; id: ObjectId };
};

/**
 * One page of the audit trail, newest first (`at`, then `_id`), at most `limit` rows, and whether
 * older rows remain. The cursor is the last row's sort key (`after`), so rows of one instant may
 * span pages without one lost or repeated, and every read is bounded by `limit`: reconcile writes
 * a run's rows at one `now`, so one instant can hold hundreds (D24 Minor 8, D21 N2).
 *
 * Unfiltered it is one keyset read on `at_id`. A filtered read sorts on `at` alone, which
 * `action_at`, `target_at` and `targetType_at` carry (a sort on `_id` too would block on the
 * sort over every matching row), so it reads the instants in `at` order and the rows of the
 * instant a page ends in by `_id`, each read limited to what the page still needs.
 */
export async function listAuditRows(
  f: AuditRowFilter,
  limit: number,
): Promise<{ rows: AuditRowDoc[]; more: boolean }> {
  const base: Filter<AuditRowDoc> = {};
  if (f.action) base.action = f.action;
  if (f.targetType) base["target.type"] = f.targetType;
  if (f.targetId) base["target.id"] = f.targetId;
  // Each read names the collection itself, so audit.test.ts's read-only guard sees every call.
  const db = await getDb();
  const want = limit + 1; // one more than the page, to know whether older rows remain
  const done = (rows: AuditRowDoc[]) => ({ rows: rows.slice(0, limit), more: rows.length > limit });

  if (Object.keys(base).length === 0) {
    const older = f.after
      ? { $or: [{ at: { $lt: f.after.at } }, { at: f.after.at, _id: { $lt: f.after.id } }] }
      : {};
    return done(
      await db
        .collection<AuditRowDoc>("audit_logs")
        .find(older)
        .sort({ at: -1, _id: -1 })
        .limit(want)
        .toArray(),
    );
  }

  const out: AuditRowDoc[] = [];
  /** The rest of instant `at` (below `below` when given), newest `_id` first. */
  const restOf = async (at: Date, below?: ObjectId) => {
    const n = want - out.length;
    const rows = await db
      .collection<AuditRowDoc>("audit_logs")
      .find({ ...base, at, ...(below && { _id: { $lt: below } }) })
      .sort({ _id: -1 })
      .limit(n)
      .toArray();
    out.push(...rows);
    return rows.length === n; // filled the page (the instant may have more)
  };
  let upper = f.after?.at;
  if (f.after && (await restOf(f.after.at, f.after.id))) return done(out);
  for (;;) {
    const batch = await db
      .collection<AuditRowDoc>("audit_logs")
      .find({ ...base, ...(upper && { at: { $lt: upper } }) })
      .sort({ at: -1 })
      .limit(want - out.length)
      .toArray();
    if (batch.length === 0) return done(out);
    const edge = batch.at(-1)!.at;
    // Every row of an instant newer than the edge is in the batch: sorted on `at`, they come first.
    out.push(
      ...batch
        .filter((r) => r.at.getTime() > edge.getTime())
        .sort(
          (a, b) =>
            b.at.getTime() - a.at.getTime() || (a._id.toHexString() < b._id.toHexString() ? 1 : -1),
        ),
    );
    if (await restOf(edge)) return done(out);
    upper = edge;
  }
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
