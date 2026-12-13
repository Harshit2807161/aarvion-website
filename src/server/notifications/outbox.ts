import { ObjectId, type ClientSession, type Filter } from "mongodb";
import { appendAudit, type AuditEntry } from "../audit.ts";
import { getDb } from "../db/client.ts";
import { withTransaction } from "../db/transaction.ts";
import { registerIndexes } from "../db/indexes.ts";
import { getSiteEnv } from "../env.ts";
import { isMockForbidden } from "../providers/guard.ts";
import {
  NOTIFY_CHANNELS,
  OUTBOX_TTL_MS,
  SEND_LEASE_MS,
  TOTAL_SENDS,
  dedupeKey,
  notifyVarsSchema,
  type NotifyChannel,
  type NotifyType,
  type NotifyVars,
} from "./rules.ts";

/**
 * The notifications outbox (N5): one document per message and channel, written inside the order
 * change's transaction and sent later by the sender (N6). This module is the only writer of the
 * collection (`notification-writers.test.ts`). No phone or email is stored: the destination is
 * read from `users` at send time, and only a masked copy (`toMasked`) is kept after a send. No
 * function reads a clock: callers pass `now`.
 *
 * States: `pending` (due at `nextAttemptAt`) → `sending` (claimed, lease until `leaseUntil`) →
 * `sent`, `skipped` or `dead` (final), or back to `pending` (retry or defer). An expired SMS lease
 * is `dead` `outcome_unknown` (MSG91 has no idempotency key, so it may have gone); an expired
 * email lease is resent (Resend dedupes on the `dedupeKey` idempotency key) until the email has
 * used `TOTAL_SENDS` attempts, then it is `dead` `outcome_unknown` too.
 */
export const NOTIFICATIONS_COLLECTION = "notifications";

registerIndexes(NOTIFICATIONS_COLLECTION, [
  { key: { dedupeKey: 1 }, name: "dedupeKey_unique", unique: true },
  { key: { status: 1, nextAttemptAt: 1 }, name: "status_nextAttemptAt" },
  { key: { status: 1, leaseUntil: 1 }, name: "status_leaseUntil" },
  { key: { orderId: 1, createdAt: 1 }, name: "orderId_createdAt" },
  // A customer's own messages: the personal data export and the erase read by user (H8, H9).
  { key: { userId: 1, createdAt: -1 }, name: "userId_createdAt" },
  { key: { expiresAt: 1 }, name: "expiresAt_ttl", expireAfterSeconds: 0 },
]);

/** A fixed code, never a provider message. */
export type NotifyError =
  | "retryable"
  | "permanent"
  | "no_template"
  | "no_channel"
  | "outcome_unknown"
  | "stale"
  | "mock_in_production";

export type NotificationDoc = {
  _id: ObjectId;
  /** `order:<orderIdHex>:<seq>:<channel>` (`dedupeKey` in rules.ts); unique. */
  dedupeKey: string;
  type: NotifyType;
  channel: NotifyChannel;
  userId: ObjectId;
  orderId: ObjectId;
  vars: NotifyVars;
  status: "pending" | "sending" | "sent" | "skipped" | "dead";
  /** Claims made; a `defer` gives its claim back. */
  attempts: number;
  nextAttemptAt: Date;
  /** Set while `sending`; also the claim's fence for `settle`. */
  leaseUntil: Date | null;
  lastError: NotifyError | null;
  providerMessageId: string | null;
  /** `maskPhone` / `maskEmail` of the destination, set on send; never the value in clear. */
  toMasked: string | null;
  createdAt: Date;
  updatedAt: Date;
  sentAt: Date | null;
  /** TTL: `createdAt` + 90 days. */
  expiresAt: Date;
  /**
   * Staff resends (`requeueNotification`), set on the original only: how many copies were made
   * from it (and from its copies), which numbers the next copy's key `<dedupeKey>:r<n>`.
   */
  resends?: number;
  /** Set on a dead row once staff resent it: the copy's id. A row is resent at most once. */
  resentAs?: ObjectId;
  /** Set on a copy: the original it was made from (the root, never another copy). */
  resendOf?: ObjectId;
};

export type SettleOutcome =
  | { kind: "sent"; providerMessageId: string; toMasked: string }
  | { kind: "skipped"; reason: "no_channel" | "no_template" }
  | { kind: "retry"; error: "retryable"; at: Date }
  | { kind: "defer"; at: Date; error?: "mock_in_production" }
  | { kind: "dead"; error: NotificationDoc["lastError"] };

const notifications = async () =>
  (await getDb()).collection<NotificationDoc>(NOTIFICATIONS_COLLECTION);

/**
 * Enqueues `type` for both channels. `vars` is parsed with the strict `NotifyVars` schema first
 * (an extra key such as `items` throws, and nothing is written). Each channel is an upsert on the
 * unique `dedupeKey` with `$setOnInsert`, never an insert, so a replay of the same change writes
 * nothing and, inside a transaction, never aborts it with E11000. Pass the caller's `session` so
 * the enqueue commits or rolls back with the order change.
 */
export async function enqueueNotification(i: {
  key: { orderId: ObjectId; seq: number | "placed" | "refund" };
  type: NotifyType;
  userId: ObjectId;
  vars: NotifyVars;
  now: Date;
  session?: ClientSession;
}): Promise<void> {
  const vars = notifyVarsSchema(getSiteEnv().appUrl, { production: isMockForbidden() }).parse(
    i.vars,
  );
  const col = await notifications();
  for (const channel of NOTIFY_CHANNELS) {
    const key = dedupeKey({ orderId: i.key.orderId.toHexString(), seq: i.key.seq, channel });
    const doc: Omit<NotificationDoc, "_id"> = {
      dedupeKey: key,
      type: i.type,
      channel,
      userId: i.userId,
      orderId: i.key.orderId,
      vars,
      status: "pending",
      attempts: 0,
      nextAttemptAt: i.now,
      leaseUntil: null,
      lastError: null,
      providerMessageId: null,
      toMasked: null,
      createdAt: i.now,
      updatedAt: i.now,
      sentAt: null,
      expiresAt: new Date(i.now.getTime() + OUTBOX_TTL_MS),
    };
    await col.updateOne(
      { dedupeKey: key },
      { $setOnInsert: doc },
      { upsert: true, ...(i.session ? { session: i.session } : {}) },
    );
  }
}

/**
 * Claims the oldest due `pending` message: one conditional `findOneAndUpdate`, so of parallel
 * claims exactly one wins. It becomes `sending` with a lease of `SEND_LEASE_MS` and `attempts` + 1.
 */
export async function claimNext(now: Date): Promise<NotificationDoc | null> {
  return (await notifications()).findOneAndUpdate(
    { status: "pending", nextAttemptAt: { $lte: now } },
    {
      $set: {
        status: "sending",
        leaseUntil: new Date(now.getTime() + SEND_LEASE_MS),
        updatedAt: now,
      },
      $inc: { attempts: 1 },
    },
    { sort: { nextAttemptAt: 1 }, returnDocument: "after" },
  );
}

/**
 * Records a claim's outcome, conditional on the message still being `sending` under the same
 * claim: `lease` is the claimed document's `leaseUntil`, unique per claim (a message is claimed
 * again only after its old lease is at or before `now`, and the new one is `now` +
 * `SEND_LEASE_MS`). So a sender whose lease expired, and whose message was recovered and claimed
 * again, cannot settle the newer claim. Returns false, changing nothing, when nothing matched.
 * - `sent`: `providerMessageId`, `toMasked` and `sentAt`;
 * - `skipped`: final, `lastError` the reason;
 * - `retry`: `pending` at `at`;
 * - `defer`: `pending` at `at` and the attempt given back (rate limit, or `mock_in_production`);
 * - `dead`: final, `lastError` the code.
 * Every outcome clears the lease.
 */
export async function settle(
  id: ObjectId,
  now: Date,
  outcome: SettleOutcome,
  lease: Date,
): Promise<boolean> {
  const common = { leaseUntil: null, updatedAt: now };
  let update: Record<string, unknown>;
  switch (outcome.kind) {
    case "sent":
      update = {
        $set: {
          ...common,
          status: "sent",
          providerMessageId: outcome.providerMessageId,
          toMasked: outcome.toMasked,
          sentAt: now,
          lastError: null,
        },
      };
      break;
    case "skipped":
      update = { $set: { ...common, status: "skipped", lastError: outcome.reason } };
      break;
    case "retry":
      update = {
        $set: { ...common, status: "pending", nextAttemptAt: outcome.at, lastError: outcome.error },
      };
      break;
    case "defer":
      update = {
        $set: {
          ...common,
          status: "pending",
          nextAttemptAt: outcome.at,
          ...(outcome.error ? { lastError: outcome.error } : {}),
        },
        $inc: { attempts: -1 },
      };
      break;
    case "dead":
      update = { $set: { ...common, status: "dead", lastError: outcome.error } };
      break;
  }
  const col = await notifications();
  const res = await col.updateOne({ _id: id, status: "sending", leaseUntil: lease }, update);
  return res.modifiedCount === 1;
}

/**
 * Settles every `sending` message whose lease ended at or before `now` (its sender died or hung).
 * An email with fewer than `TOTAL_SENDS` attempts goes back to `pending`, due now: Resend dedupes
 * the resend on its idempotency key. Everything else is `dead` with `outcome_unknown` and is never
 * resent, because it may already have gone: an SMS (MSG91 has no idempotency key), and an email
 * that has used all its sends (a later resend could fall outside Resend's ~24 h key window). Each
 * is one conditional update on `{ status: "sending", leaseUntil <= now, ... }`; `resent` counts
 * the requeued, `lost` the dead.
 */
export async function recoverExpiredLeases(now: Date): Promise<{ resent: number; lost: number }> {
  const col = await notifications();
  const expired = { status: "sending" as const, leaseUntil: { $lte: now } };
  const email = await col.updateMany(
    { ...expired, channel: "email", attempts: { $lt: TOTAL_SENDS } },
    { $set: { status: "pending", nextAttemptAt: now, leaseUntil: null, updatedAt: now } },
  );
  // After the requeue above, every message still matching is an SMS or a capped email.
  const lost = await col.updateMany(expired, {
    $set: { status: "dead", lastError: "outcome_unknown", leaseUntil: null, updatedAt: now },
  });
  return { resent: email.modifiedCount, lost: lost.modifiedCount };
}

/** An order's messages, oldest first (then SMS before email). For tests and the staff view. */
export async function listForOrder(orderId: ObjectId): Promise<NotificationDoc[]> {
  return (await notifications())
    .find({ orderId })
    .sort({ createdAt: 1, channel: -1, _id: 1 })
    .toArray();
}

/** What staff see of a message: never `vars` (it holds the order link) and never a destination. */
export type StaffNotificationRow = {
  id: string;
  orderNumber: string | null;
  type: NotifyType;
  channel: NotifyChannel;
  status: NotificationDoc["status"];
  attempts: number;
  lastError: NotifyError | null;
  /** `maskPhone` / `maskEmail`, set when a send went out; else null. */
  toMasked: string | null;
  createdAt: string;
  sentAt: string | null;
  /** The copy a resend made, once there is one. */
  resentAs: string | null;
  /** Dead, not yet resent and not `stale` (a late message is worse than none, ruling R7). */
  canResend: boolean;
  /** The resend needs staff to confirm they checked the customer did not get the message. */
  confirmRequired: boolean;
};

const STAFF_PAGE = 50;
const STAFF_PAGE_MAX = 100;
/** The orders collection's name (importing `orders.ts` would make a cycle: it enqueues here). */
const ORDERS = "orders";

function staffRow(n: NotificationDoc, orderNumber: string | null): StaffNotificationRow {
  const dead = n.status === "dead" && n.resentAs === undefined && n.lastError !== "stale";
  return {
    id: n._id.toHexString(),
    orderNumber,
    type: n.type,
    channel: n.channel,
    status: n.status,
    attempts: n.attempts,
    lastError: n.lastError,
    toMasked: n.toMasked,
    createdAt: n.createdAt.toISOString(),
    sentAt: n.sentAt ? n.sentAt.toISOString() : null,
    resentAs: n.resentAs ? n.resentAs.toHexString() : null,
    canResend: dead,
    confirmRequired: dead && n.lastError === "outcome_unknown",
  };
}

async function orderNumbers(orderIds: ObjectId[]): Promise<Map<string, string>> {
  const found = await (
    await getDb()
  )
    .collection<{ _id: ObjectId; number: string }>(ORDERS)
    .find({ _id: { $in: orderIds } }, { projection: { number: 1 } })
    .toArray();
  return new Map(found.map((o) => [o._id.toHexString(), o.number]));
}

/**
 * The dead messages for the staff queue, newest first, `after` the id of the last row of the
 * previous page (a malformed one gives an empty page). `next` is that last row's id while more
 * remain.
 */
export async function listForStaff(f: {
  status: "dead";
  after?: string;
  limit?: number;
}): Promise<{ rows: StaffNotificationRow[]; next: string | null }> {
  const limit = Math.min(Math.max(Math.trunc(f.limit ?? STAFF_PAGE), 1), STAFF_PAGE_MAX);
  const filter: Filter<NotificationDoc> = { status: f.status };
  if (f.after !== undefined) {
    if (!ObjectId.isValid(f.after)) return { rows: [], next: null };
    filter._id = { $lt: new ObjectId(f.after) };
  }
  const docs = await (
    await notifications()
  )
    .find(filter)
    .sort({ _id: -1 })
    .limit(limit + 1)
    .toArray();
  const page = docs.slice(0, limit);
  const numbers = await orderNumbers(page.map((n) => n.orderId));
  return {
    rows: page.map((n) => staffRow(n, numbers.get(n.orderId.toHexString()) ?? null)),
    next: docs.length > limit ? page[page.length - 1]!._id.toHexString() : null,
  };
}

/** An order's messages of every status as staff rows, oldest first; null when no such order. */
export async function listForOrderNumber(number: string): Promise<StaffNotificationRow[] | null> {
  const order = await (
    await getDb()
  )
    .collection<{ _id: ObjectId; number: string }>(ORDERS)
    .findOne({ number }, { projection: { number: 1 } });
  if (!order) return null;
  return (await listForOrder(order._id)).map((n) => staffRow(n, order.number));
}

/** How many messages are dead (the dashboard's count; `status_nextAttemptAt` serves the scan). */
export async function countDeadNotifications(): Promise<number> {
  return (await notifications()).countDocuments({ status: "dead" });
}

export type RequeueResult =
  | { ok: true; newId: string }
  | {
      ok: false;
      error: "not_found" | "not_dead" | "stale" | "confirm_required" | "already_resent";
    };

/**
 * Staff resend of a dead message (Task D13), in one transaction: claim the row, copy it, count the
 * resend on the original and write the `notify.resend` audit row.
 *
 * - The claim is one conditional update on `{ _id, status: "dead", resentAs absent, lastError not
 *   stale }`, so of parallel resends one wins and a `sent` or already resent row is refused. A
 *   `stale` row (older than the send window: a late message is worse than none) is never resent
 *   (ruling R7).
 * - A row with `lastError "outcome_unknown"`, SMS or email, may already have reached the customer
 *   (MSG91 has no idempotency key; an email past Resend's key window can duplicate), so it needs
 *   `confirmUnknownSms`, the caller's record that staff checked the customer did not get it.
 *   Without it nothing is written (`confirm_required`).
 * - The copy is a `pending` row due `now` with a fresh TTL and `dedupeKey` `<originalKey>:r<n>`,
 *   `n` the original's `resends` after this one (a copy of a copy keys off the original, so keys
 *   never collide, and Resend sees a new idempotency key).
 */
export async function requeueNotification(i: {
  id: ObjectId;
  confirmUnknownSms: boolean;
  staff: { actor: Extract<AuditEntry["actor"], { type: "user" }> };
  now: Date;
}): Promise<RequeueResult> {
  const { id, confirmUnknownSms, staff, now } = i;
  const col = await notifications();
  return withTransaction(async (session): Promise<RequeueResult> => {
    const newId = new ObjectId();
    const claimed = await col.findOneAndUpdate(
      {
        _id: id,
        status: "dead",
        resentAs: { $exists: false },
        lastError: { $nin: confirmUnknownSms ? ["stale"] : ["stale", "outcome_unknown"] },
      },
      { $set: { resentAs: newId, updatedAt: now } },
      { session, returnDocument: "after" },
    );
    if (!claimed) {
      const row = await col.findOne({ _id: id }, { session });
      if (!row) return { ok: false, error: "not_found" };
      if (row.status !== "dead") return { ok: false, error: "not_dead" };
      if (row.resentAs !== undefined) return { ok: false, error: "already_resent" };
      if (row.lastError === "stale") return { ok: false, error: "stale" };
      return { ok: false, error: "confirm_required" };
    }
    const rootId = claimed.resendOf ?? claimed._id;
    const root = await col.findOneAndUpdate(
      { _id: rootId },
      { $inc: { resends: 1 }, $set: { updatedAt: now } },
      { session, returnDocument: "after" },
    );
    if (!root) throw new Error("requeueNotification: the original row is gone");
    const copy: NotificationDoc = {
      _id: newId,
      dedupeKey: `${root.dedupeKey}:r${root.resends ?? 1}`,
      type: claimed.type,
      channel: claimed.channel,
      userId: claimed.userId,
      orderId: claimed.orderId,
      vars: claimed.vars,
      status: "pending",
      attempts: 0,
      nextAttemptAt: now,
      leaseUntil: null,
      lastError: null,
      providerMessageId: null,
      toMasked: null,
      createdAt: now,
      updatedAt: now,
      sentAt: null,
      expiresAt: new Date(now.getTime() + OUTBOX_TTL_MS),
      resendOf: rootId,
    };
    await col.insertOne(copy, { session });
    await appendAudit(
      {
        at: now,
        action: "notify.resend",
        actor: staff.actor,
        target: { type: "notification", id: id.toHexString() },
        meta: {
          notificationId: id.toHexString(),
          type: claimed.type,
          channel: claimed.channel,
          confirmedUnknown: claimed.lastError === "outcome_unknown" && confirmUnknownSms,
        },
      },
      { session },
    );
    return { ok: true, newId: newId.toHexString() };
  });
}
