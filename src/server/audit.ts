import { MongoServerError, type ClientSession, type ObjectId } from "mongodb";
import { getDb } from "./db/client.ts";
import { registerIndexes } from "./db/indexes.ts";
import type { Role } from "./auth/roles.ts";

registerIndexes("audit_logs", [
  { key: { at: -1 }, name: "at_desc" },
  { key: { "actor.userId": 1, at: -1 }, name: "actorUserId_at_desc" },
  // A row that must be written once per event (`appendAudit`'s `dedupeKey`). Partial: most rows
  // have none.
  {
    key: { dedupeKey: 1 },
    name: "dedupeKey_unique",
    unique: true,
    partialFilterExpression: { dedupeKey: { $type: "string" } },
  },
]);

export type AuditAction =
  | "auth.login"
  | "auth.logout"
  | "rx.upload"
  | "rx.view"
  | "order.place"
  | "order.status"
  | "payment.paid"
  | "payment.mismatch"
  | "payment.failed"
  | "payment.check_blocked"
  | "refund.requested"
  | "refund.processed"
  | "refund.failed"
  | "refund.blocked"
  | "refund.mismatch"
  | "files.sweep";

/** Ids, hashes and flags only: never a phone, email, code or token. */
export type AuditEntry = {
  at: Date;
  action: AuditAction;
  actor: { type: "user"; userId: ObjectId; role: Role } | { type: "system" };
  target?: { type: string; id: string };
  meta?: Record<string, string | number | boolean | null>;
  /** One row per key (`dedupeKey_unique`): ids only, e.g. `payment.mismatch:<orderId>:<paymentId>`. */
  dedupeKey?: string;
};

/**
 * Append-only, and the only writer of the collection. With `session` the row joins the caller's
 * transaction: it commits with it, and a failed insert aborts it. Without one it is written at once.
 * A row with `dedupeKey` is written once: a repeat hits `dedupeKey_unique` and is skipped (false).
 * Use it without a session only, since a duplicate-key error aborts a transaction.
 */
export async function appendAudit(
  entry: AuditEntry,
  opts: { session?: ClientSession } = {},
): Promise<boolean> {
  if (entry.dedupeKey !== undefined && opts.session) {
    throw new Error("appendAudit: a dedupeKey row is written outside a transaction");
  }
  try {
    await (
      await getDb()
    )
      .collection<AuditEntry>("audit_logs")
      .insertOne({ ...entry }, { session: opts.session });
    return true;
  } catch (e) {
    if (entry.dedupeKey !== undefined && e instanceof MongoServerError && e.code === 11000) {
      return false;
    }
    throw e;
  }
}
