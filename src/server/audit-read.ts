import type { Document } from "mongodb";
import { getDb } from "./db/client.ts";

/**
 * Read-only access to the audit log, for the staff queues (D8; the audit page, D21, joins them).
 * `appendAudit` stays the only writer: nothing here inserts, updates or deletes, and
 * `audit.test.ts` pins that. Server only.
 */

/** Runs a read-only aggregation over the audit rows (never a `$out` or `$merge` stage). */
export async function aggregateAudit<T extends Document>(pipeline: Document[]): Promise<T[]> {
  if (pipeline.some((stage) => "$out" in stage || "$merge" in stage)) {
    throw new Error("aggregateAudit: a read-only pipeline");
  }
  return (await getDb()).collection("audit_logs").aggregate<T>(pipeline).toArray();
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
