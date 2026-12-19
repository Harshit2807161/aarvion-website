import { MongoServerError, type ClientSession, type ObjectId } from "mongodb";
import { getDb } from "./db/client.ts";
import { registerIndexes } from "./db/indexes.ts";
import {
  ACCOUNT_AUDIT_ACTIONS,
  ACCOUNT_AUDIT_TTL_SEC,
  AUDIT_TTL_SEC,
} from "./privacy/inventory.ts";
import type { Role } from "./auth/roles.ts";

registerIndexes("audit_logs", [
  // `at_desc` ({ at: -1 }) was dropped from the register (D24 Minor 8, D21 N7): no query uses
  // it since `at_id`; drop it by hand on existing databases (`pnpm db:indexes --check` lists it).
  // The audit page's unfiltered list: newest first, `_id` breaking ties (`listAuditRows`).
  { key: { at: -1, _id: -1 }, name: "at_id" },
  { key: { "actor.userId": 1, at: -1 }, name: "actorUserId_at_desc" },
  // A row that must be written once per event (`appendAudit`'s `dedupeKey`). Partial: most rows
  // have none.
  {
    key: { dedupeKey: 1 },
    name: "dedupeKey_unique",
    unique: true,
    partialFilterExpression: { dedupeKey: { $type: "string" } },
  },
  // The staff queues and the audit page filter by action; an order's history panel by target.
  { key: { action: 1, at: -1 }, name: "action_at" },
  { key: { "target.type": 1, "target.id": 1, at: -1 }, name: "target_at" },
  // The audit page filtered by record type alone ("every product entry"), newest first.
  { key: { "target.type": 1, at: -1 }, name: "targetType_at" },
  // Rows expire eight years after `at` (the sale and dispensing records' period). `at_desc` cannot carry it: an
  // index is matched by name, so a TTL needs a new one. Some rows are read as live state (D8's
  // open payment mismatches: `payment.mismatch` minus `payment.mismatch_resolved`), so a state
  // that can stay open longer than this period would lose its row: keep every such state shorter.
  { key: { at: 1 }, name: "at_ttl", expireAfterSeconds: AUDIT_TTL_SEC },
  // Sign-in, account and data-download rows explain no sale or prescription: 180 days (D1).
  {
    key: { at: 1 },
    name: "at_ttl_account_180d",
    expireAfterSeconds: ACCOUNT_AUDIT_TTL_SEC,
    partialFilterExpression: { action: { $in: [...ACCOUNT_AUDIT_ACTIONS] } },
  },
]);

/**
 * Every audit action, as a runtime list (the admin audit filter validates against it). The staff
 * actions from `staff.role` to `notify.resend` are Phase D's, `account.*` Phase P's, and
 * `privacy.*` and `retention.run` Phase H's; a new action joins this list.
 */
export const AUDIT_ACTIONS = [
  "auth.login",
  "auth.logout",
  "rx.upload",
  "rx.view",
  "order.place",
  "order.status",
  "payment.paid",
  "payment.mismatch",
  "payment.failed",
  "payment.check_blocked",
  "refund.requested",
  "refund.processed",
  "refund.failed",
  "refund.blocked",
  "refund.mismatch",
  "files.sweep",
  "staff.role",
  "staff.status",
  "staff.profile",
  "rx.approve",
  "rx.reject",
  "order.view",
  "order.cod_collected",
  "return.open",
  "return.decide",
  "return.settle",
  "refund.retry",
  "refund.resolved",
  "payment.mismatch_resolved",
  "payment.check_resolved",
  "product.create",
  "product.update",
  "product.photos",
  "category.update",
  // A catalogue migration's conflict accepted by the operator (`pnpm catalogue:migrate --accept`).
  "catalogue.accept",
  "notify.resend",
  "account.profile",
  "account.marketing",
  "account.channel_add",
  "account.channel_change",
  "privacy.export",
  "privacy.request",
  "privacy.erase",
  "privacy.refuse",
  "retention.run",
  "enquiry.list",
  "enquiry.handled",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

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
