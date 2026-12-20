import { ObjectId, type ClientSession } from "mongodb";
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
  STALE_AFTER_MS,
} from "./rules.ts";
import { smsOffered } from "./sms-config.ts";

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

/**
 * The one message that is not about an order (B1): a bulk-order enquiry, emailed to the configured
 * inbox (`ENQUIRY_INBOX`). The row holds only the enquiry's id; the sender reads the enquiry and
 * the inbox at send time, so no name, phone, email or request text is stored here.
 */
export const ENQUIRY_NOTIFY_TYPE = "bulk_enquiry";

/**
 * The buyer's acknowledgement of their enquiry (D1), emailed once to the address they gave. Like the
 * inbox email its row holds only the enquiry's id.
 */
export const ENQUIRY_ACK_TYPE = "bulk_enquiry_ack";

/** The filter of order messages: staff lists, counts and resends cover these only. */
export const ORDER_MESSAGES = { orderId: { $exists: true } } as const;

/** A fixed code, never a provider message. */
export type NotifyError =
  | "retryable"
  | "permanent"
  | "no_template"
  | "no_channel"
  | "outcome_unknown"
  | "stale"
  | "mock_in_production";

/** An order message (the outbox's main kind). */
export type NotificationDoc = OutboxFields & {
  /** `order:<orderIdHex>:<seq>:<channel>` (`dedupeKey` in rules.ts); unique. */
  dedupeKey: string;
  type: NotifyType;
  channel: NotifyChannel;
  userId: ObjectId;
  orderId: ObjectId;
  vars: NotifyVars;
};

/**
 * A bulk-order enquiry's email: to the inbox (`enquiry:<enquiryIdHex>:email`) or the buyer's
 * acknowledgement (`enquiry:<enquiryIdHex>:ack`).
 */
export type EnquiryNotificationDoc = OutboxFields & {
  dedupeKey: string;
  type: typeof ENQUIRY_NOTIFY_TYPE | typeof ENQUIRY_ACK_TYPE;
  channel: "email";
  enquiryId: ObjectId;
};

/** Any row of the collection: what the sender claims and settles. */
export type OutboxDoc = NotificationDoc | EnquiryNotificationDoc;

type OutboxFields = {
  _id: ObjectId;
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
  /** Set on a copy: which resend of the original this is (1 to `MAX_RESENDS`). */
  resendNo?: number;
  /** Set on a copy: the original's `createdAt`, so the copy's age is the original's (R7). */
  originCreatedAt?: Date;
};

export type SettleOutcome =
  | { kind: "sent"; providerMessageId: string; toMasked: string }
  | { kind: "skipped"; reason: "no_channel" | "no_template" }
  | { kind: "retry"; error: "retryable"; at: Date }
  | { kind: "defer"; at: Date; error?: "mock_in_production" }
  | { kind: "dead"; error: OutboxDoc["lastError"] };

const notifications = async () => (await getDb()).collection<OutboxDoc>(NOTIFICATIONS_COLLECTION);
const orderMessages = async () =>
  (await getDb()).collection<NotificationDoc>(NOTIFICATIONS_COLLECTION);

/**
 * Enqueues `type` for each channel in `channels` (both when omitted). `vars` is parsed with the strict `NotifyVars` schema first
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
  /** The channels to queue; every channel when omitted (the order hooks pass the user's own). */
  channels?: readonly NotifyChannel[];
}): Promise<void> {
  const vars = notifyVarsSchema(getSiteEnv().appUrl, { production: isMockForbidden() }).parse(
    i.vars,
  );
  const col = await orderMessages();
  for (const channel of i.channels ?? NOTIFY_CHANNELS) {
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

const enquiryKey = (id: ObjectId, type: EnquiryNotificationDoc["type"]) =>
  `enquiry:${id.toHexString()}:${type === ENQUIRY_ACK_TYPE ? "ack" : "email"}`;

/**
 * Deletes the emails of these types about these enquiries (the privacy erase), in the caller's
 * transaction. A sent acknowledgement keeps a masked form of the buyer's address, so it goes with it.
 */
export async function deleteEnquiryEmails(
  ids: readonly ObjectId[],
  types: readonly EnquiryNotificationDoc["type"][],
  session: ClientSession,
): Promise<void> {
  if (ids.length === 0) return;
  const keys = ids.flatMap((id) => types.map((t) => enquiryKey(id, t)));
  await (await notifications()).deleteMany({ dedupeKey: { $in: keys } }, { session });
}

/**
 * Queues an email about enquiry `enquiryId`, in the caller's transaction (the enquiry's insert), as
 * an upsert on its `dedupeKey` like every other message: to the inbox, or the buyer's acknowledgement.
 */
export async function enqueueEnquiryEmail(i: {
  enquiryId: ObjectId;
  type: EnquiryNotificationDoc["type"];
  now: Date;
  session: ClientSession;
}): Promise<void> {
  const key = enquiryKey(i.enquiryId, i.type);
  const doc: Omit<EnquiryNotificationDoc, "_id"> = {
    dedupeKey: key,
    type: i.type,
    channel: "email",
    enquiryId: i.enquiryId,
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
  await (
    await notifications()
  ).updateOne({ dedupeKey: key }, { $setOnInsert: doc }, { upsert: true, session: i.session });
}

/**
 * Claims the oldest due `pending` message: one conditional `findOneAndUpdate`, so of parallel
 * claims exactly one wins. It becomes `sending` with a lease of `SEND_LEASE_MS` and `attempts` + 1.
 */
export async function claimNext(now: Date): Promise<OutboxDoc | null> {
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

/**
 * The enquiries whose email `recoverExpiredLeases(now)` marked `dead` (`outcome_unknown`, stamped
 * `updatedAt: now`), read after it from the rows as they now are, so a message a slow sender
 * settled `sent` in between is never among them (B1 part 2).
 */
export async function lostEnquiryEmails(now: Date): Promise<ObjectId[]> {
  const rows = await (
    await notifications()
  )
    .find(
      { type: ENQUIRY_NOTIFY_TYPE, status: "dead", lastError: "outcome_unknown", updatedAt: now },
      { projection: { enquiryId: 1 } },
    )
    .toArray();
  return rows.flatMap((r) => ("enquiryId" in r ? [r.enquiryId] : []));
}

/** An order's messages, oldest first (then SMS before email). For tests and the staff view. */
export async function listForOrder(orderId: ObjectId): Promise<NotificationDoc[]> {
  return (await orderMessages())
    .find({ orderId })
    .sort({ createdAt: 1, channel: -1, _id: 1 })
    .toArray();
}

/**
 * How many order messages are dead (the dashboard's count; `status_nextAttemptAt` serves the scan).
 * An enquiry email is left out, as from the staff list: the enquiry itself stays in `enquiries`.
 */
export async function countDeadNotifications(): Promise<number> {
  return (await notifications()).countDocuments({ status: "dead", ...ORDER_MESSAGES });
}

/** Resends allowed per original message (and its copies). */
export const MAX_RESENDS = 3;

export type RequeueError =
  | "not_found"
  | "not_dead"
  | "sms_off"
  | "stale"
  | "confirm_required"
  | "already_resent"
  | "resend_limit";
export type RequeueResult = { ok: true; newId: string } | { ok: false; error: RequeueError };

/** The age basis of a message for resends: a copy counts from its original's creation. */
export const originOf = (n: Pick<NotificationDoc, "createdAt" | "originCreatedAt">): Date =>
  n.originCreatedAt ?? n.createdAt;

/** Whether a resend of `n` is refused, and why (the order of the answers is the contract). */
function refusal(n: NotificationDoc, confirm: boolean, now: Date): RequeueError | null {
  if (n.status !== "dead") return "not_dead";
  if (n.resentAs !== undefined) return "already_resent";
  if (n.channel === "sms" && !smsOffered()) return "sms_off"; // the sender would only skip it
  if (n.lastError === "stale" || now.getTime() - originOf(n).getTime() >= STALE_AFTER_MS) {
    return "stale";
  }
  if ((n.resendNo ?? 0) >= MAX_RESENDS) return "resend_limit";
  if (n.lastError === "outcome_unknown" && !confirm) return "confirm_required";
  return null;
}

/** Whether staff may resend `n` now (the same rules as `requeueNotification`, confirmation aside). */
export const canResend = (n: NotificationDoc, now: Date): boolean => refusal(n, true, now) === null;

/** The transaction hit a state `requeueNotification` answers as a refusal: abort, write nothing. */
class Refused extends Error {
  constructor(readonly code: RequeueError) {
    super(code);
  }
}

/**
 * Staff resend of a dead message (Task D13), in one transaction: claim the row, copy it, count the
 * resend on the original and write the `notify.resend` audit row.
 *
 * - The claim is one conditional update on `{ _id, status: "dead", resentAs absent }`, so of
 *   parallel resends one wins and a `sent` or already resent row is refused.
 * - A `stale` row, or one whose original is `STALE_AFTER_MS` (48 h) old or more, is never resent
 *   (ruling R7: a late message is worse than none; the copy's fresh `createdAt` would otherwise
 *   dodge the sender's stale guard). A copy carries its original's age (`originCreatedAt`).
 * - At most `MAX_RESENDS` copies per original (`resend_limit`).
 * - A row with `lastError "outcome_unknown"`, SMS or email, may already have reached the customer
 *   (MSG91 has no idempotency key; an email past Resend's key window can duplicate), so it needs
 *   `confirmUnknownSms`, the caller's record that staff checked the customer did not get it.
 * - The copy is a `pending` row due `now` with a fresh TTL and `dedupeKey` `<originalKey>:r<n>`,
 *   `n` the original's `resends` after this one (a copy of a copy keys off the original, so keys
 *   never collide, and Resend sees a new idempotency key). An original the TTL has removed is
 *   `not_found`. The audit row carries the copy's id (`copyId`).
 */
export async function requeueNotification(i: {
  id: ObjectId;
  confirmUnknownSms: boolean;
  staff: { actor: Extract<AuditEntry["actor"], { type: "user" }> };
  now: Date;
}): Promise<RequeueResult> {
  const { id, confirmUnknownSms, staff, now } = i;
  const col = await orderMessages();
  try {
    return await withTransaction(async (session): Promise<RequeueResult> => {
      // Order messages only: an enquiry email is never listed to staff, so it is never resent.
      const row = await col.findOne({ _id: id, ...ORDER_MESSAGES }, { session });
      if (!row) return { ok: false, error: "not_found" };
      const why = refusal(row, confirmUnknownSms, now);
      if (why) return { ok: false, error: why };
      const rootId = row.resendOf ?? row._id;

      const newId = new ObjectId();
      const claimed = await col.findOneAndUpdate(
        { _id: id, status: "dead", resentAs: { $exists: false } },
        { $set: { resentAs: newId, updatedAt: now } },
        { session, returnDocument: "after" },
      );
      if (!claimed) throw new Refused("already_resent");
      const root = await col.findOneAndUpdate(
        { _id: rootId },
        { $inc: { resends: 1 }, $set: { updatedAt: now } },
        { session, returnDocument: "after" },
      );
      if (!root) throw new Refused("not_found");
      const resendNo = root.resends ?? 1;
      const copy: NotificationDoc = {
        _id: newId,
        dedupeKey: `${root.dedupeKey}:r${resendNo}`,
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
        resendNo,
        originCreatedAt: root.createdAt,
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
            copyId: newId.toHexString(),
          },
        },
        { session },
      );
      return { ok: true, newId: newId.toHexString() };
    });
  } catch (e) {
    // A claim that lost a write-conflict retry reads the winner's state next time round; a state
    // found mid-transaction aborts it (nothing commits) and is answered as the refusal it is.
    if (e instanceof Refused) return { ok: false, error: e.code };
    throw e;
  }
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
  const res = await (await orderMessages()).deleteMany({ userId }, { session });
  return res.deletedCount;
}
