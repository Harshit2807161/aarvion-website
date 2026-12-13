import type { ClientSession, ObjectId } from "mongodb";
import { getDb } from "../db/client.ts";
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

/**
 * Deletes every message of `userId` (the privacy erase), in the caller's transaction, and returns
 * how many. Reads `userId_createdAt`. A message holds no phone or email, only the user's id, an
 * order and the type, but it is personal data of that user.
 */
export async function deleteNotificationsForUser(
  userId: ObjectId,
  session: ClientSession,
): Promise<number> {
  const res = await (await notifications()).deleteMany({ userId }, { session });
  return res.deletedCount;
}
