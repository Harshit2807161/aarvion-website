import type { ClientSession, ObjectId } from "mongodb";
import { appendAudit } from "../audit.ts";
import { revokeUserSessions } from "../auth/sessions.ts";
import { USERS_COLLECTION, type UserDoc } from "../auth/users.ts";
import { CARTS_COLLECTION } from "../cart/carts.ts";
import { getDb } from "../db/client.ts";
import { withTransaction } from "../db/transaction.ts";
import { getDeps } from "../deps.ts";
import { log } from "../log.ts";
import { deleteNotificationsForUser } from "../notifications/outbox.ts";
import { eraseEnquiriesForContacts, verifiedContacts } from "../enquiries/enquiries.ts";
import {
  PRESCRIPTIONS_COLLECTION,
  RX_STAGING_COLLECTION,
  type RxDoc,
} from "../prescriptions/prescriptions.ts";
import { hasUnfinishedOrder, rxReferencedByOrder } from "./kept.ts";
import { privacyRequests, type PrivacyRefusalReason, type PrivacyRequestDoc } from "./requests.ts";

/**
 * The owner's erase (DPDP right to erasure), run by `pnpm privacy erase`. What it deletes and keeps
 * is provisional until the owner's lawyer confirms it (gate G9):
 *
 * - Deleted: the `users` document (identifiers, Google id, name, addresses, consents), every
 *   session, the cart, the user's notifications, their unused upload slots (`rx_staging`) and every
 *   prescription no order references, with its file.
 * - Kept: every order (the sale record: lines, totals, the address snapshot), the prescriptions an
 *   order references (the dispensing record), and the audit rows (ids only).
 * - Refused: `open_orders` while any order is not `delivered` or `cancelled`, still owes a
 *   refund, or is delivered with an open return; `staff_account` for a non-customer role (demote with `pnpm staff` first).
 *
 * Concurrency: a snapshot transaction conflicts only on writes, and a read of "no open orders"
 * is not one. The erase therefore deletes the cart (a write), and every order placement writes
 * that same document in its own transaction (`place.ts`: COD clears it, prepaid marks it), so an
 * erase and a placement running together cannot both commit: the driver retries the loser, which
 * then sees the other's result (an order, or no cart). A cart that did not exist when the erase
 * read it is created by an upsert here, so even that interleaving conflicts.
 *
 * An Rx upload finishing at the same time is fenced the same way: its transaction takes the
 * user's staging slot (a delete) and inserts the record, so the erase deletes the user's slots in
 * its own transaction. The two then conflict, and whichever commits second sees the other: the
 * erase finds and deletes the new record, or the finish finds no slot and drops its file.
 *
 * Left to their TTL, not erased: OTP challenges and OTP rate-limit rows (they carry the phone,
 * minutes to hours), an unfinished Google sign-in (`google_signins`, 10 minutes: it holds no user
 * id) and the dev outbox (phone and email, development and Preview only, 24 h).
 */

export type EraseCounts = {
  sessions: number;
  carts: number;
  prescriptions: number;
  notifications: number;
  /** Bulk-order enquiries deleted: phone and email both the account's verified ones (B1). */
  enquiries: number;
  /** Enquiries that shared one verified contact: that contact removed, the rest kept. */
  enquiriesScrubbed: number;
  files: number;
};

export type EraseError = "not_found" | "not_open" | "open_orders" | "staff_account";
/** Hex ids of the enquiries the erase deleted or scrubbed: their inbox emails are cleaned by hand. */
export type EnquiryIds = { deleted: string[]; scrubbed: string[] };
export type EraseResult =
  { ok: true; counts: EraseCounts; enquiryIds: EnquiryIds } | { ok: false; error: EraseError };

type Outcome =
  | { kind: "done"; counts: Omit<EraseCounts, "files">; keys: string[]; enquiryIds: EnquiryIds }
  | { kind: "refused"; error: "open_orders" | "staff_account" }
  | { kind: "none"; error: "not_found" | "not_open" };

async function close(
  requestId: ObjectId,
  status: "done" | "refused",
  reason: PrivacyRefusalReason | null,
  now: Date,
  session: ClientSession,
): Promise<void> {
  const res = await (
    await privacyRequests()
  ).updateOne(
    { _id: requestId, status: "open" },
    { $set: { status, reason, closedAt: now } },
    { session },
  );
  // Read as open a moment ago in this transaction: a miss is a bug or a conflict, never a no-op.
  if (res.modifiedCount !== 1) throw new Error("privacy_request_not_open");
}

/** The user's prescriptions no order references: [id, file key]. */
async function unreferencedRx(
  userId: ObjectId,
  session: ClientSession,
): Promise<{ ids: ObjectId[]; keys: string[]; kept: number }> {
  const all = await (
    await getDb()
  )
    .collection<RxDoc>(PRESCRIPTIONS_COLLECTION)
    .find({ userId }, { session, projection: { _id: 1, "file.key": 1 } })
    .toArray();
  const ids: ObjectId[] = [];
  const keys: string[] = [];
  for (const rx of all) {
    if (await rxReferencedByOrder(rx._id, session)) continue;
    ids.push(rx._id);
    keys.push(rx.file.key);
  }
  return { ids, keys, kept: all.length - ids.length };
}

/**
 * Deletes everything of `userId` except the `users` document and the request, in the caller's
 * transaction. The erase runs it for a live user; for a request whose user is already gone it
 * sweeps whatever a crash or a late write left behind, so `done` means done.
 */
async function sweepUser(
  userId: ObjectId,
  now: Date,
  session: ClientSession,
  user: UserDoc | null,
): Promise<{
  counts: Omit<EraseCounts, "files">;
  keys: string[];
  kept: number;
  enquiryIds: EnquiryIds;
}> {
  const db = await getDb();
  const rx = await unreferencedRx(userId, session);
  const prescriptions =
    rx.ids.length === 0
      ? 0
      : (
          await db
            .collection<RxDoc>(PRESCRIPTIONS_COLLECTION)
            .deleteMany({ _id: { $in: rx.ids } }, { session })
        ).deletedCount;
  // An upload finishing now takes its slot and inserts a record: deleting the slots makes that
  // conflict with this transaction instead of committing a record for an erased user.
  await db.collection(RX_STAGING_COLLECTION).deleteMany({ userId }, { session });
  // The cart is the write a concurrent placement also makes. Upserting a marker first makes a
  // cart that appeared after this transaction's snapshot conflict too, instead of surviving.
  const cart = db.collection(CARTS_COLLECTION);
  const marker = await cart.updateOne(
    { _id: userId },
    { $set: { erasing: now } },
    { upsert: true, session },
  );
  const deleted = (await cart.deleteOne({ _id: userId }, { session })).deletedCount;
  // A cart the marker created did not exist before: it is not one the user had.
  const carts = marker.upsertedCount === 1 ? 0 : deleted;
  const sessions = await revokeUserSessions(userId, { session });
  const notifications = await deleteNotificationsForUser(userId, session);
  // A user already gone has no phone or email left to match an enquiry on.
  const e = user
    ? await eraseEnquiriesForContacts(verifiedContacts(user), session)
    : { deleted: [], scrubbed: [] };
  return {
    counts: {
      sessions,
      carts,
      prescriptions,
      notifications,
      enquiries: e.deleted.length,
      enquiriesScrubbed: e.scrubbed.length,
    },
    enquiryIds: {
      deleted: e.deleted.map((id) => id.toHexString()),
      scrubbed: e.scrubbed.map((id) => id.toHexString()),
    },
    keys: rx.keys,
    kept: rx.kept,
  };
}

/**
 * Erases one customer for the open request `requestId`, in one transaction (the driver retries it
 * on a `TransientTransactionError`), then deletes the collected files one by one, best effort:
 * a failed delete is logged by error name and N8's sweep removes the orphan later. A refusal
 * closes the request `refused` with its reason and writes `privacy.refuse`. A request whose user
 * is already gone is closed `done`.
 */
export async function eraseUser(i: { requestId: ObjectId; now: Date }): Promise<EraseResult> {
  const { requestId, now } = i;
  const outcome = await withTransaction<Outcome>(async (session) => {
    const request = await (await privacyRequests()).findOne({ _id: requestId }, { session });
    if (!request) return { kind: "none", error: "not_found" };
    if (request.status !== "open") return { kind: "none", error: "not_open" };
    const { userId } = request;
    const target = { type: "user", id: userId.toHexString() };
    const db = await getDb();

    const user = await db
      .collection<UserDoc>(USERS_COLLECTION)
      .findOne({ _id: userId }, { session });
    if (!user) {
      const swept = await sweepUser(userId, now, session, null);
      await close(requestId, "done", null, now, session);
      await appendAudit(
        {
          at: now,
          action: "privacy.erase",
          actor: { type: "system" },
          target,
          meta: { ...swept.counts, prescriptionsKept: swept.kept },
        },
        { session },
      );
      return {
        kind: "done",
        counts: swept.counts,
        keys: swept.keys,
        enquiryIds: swept.enquiryIds,
      };
    }

    const refusal =
      user.role !== "customer"
        ? "staff_account"
        : (await hasUnfinishedOrder(userId, session))
          ? "open_orders"
          : null;
    if (refusal) {
      await close(requestId, "refused", refusal, now, session);
      await appendAudit(
        {
          at: now,
          action: "privacy.refuse",
          actor: { type: "system" },
          target,
          meta: { reason: refusal },
        },
        { session },
      );
      return { kind: "refused", error: refusal };
    }

    const swept = await sweepUser(userId, now, session, user);
    await db.collection<UserDoc>(USERS_COLLECTION).deleteOne({ _id: userId }, { session });
    await close(requestId, "done", null, now, session);
    await appendAudit(
      {
        at: now,
        action: "privacy.erase",
        actor: { type: "system" },
        target,
        meta: { ...swept.counts, prescriptionsKept: swept.kept },
      },
      { session },
    );
    return {
      kind: "done",
      counts: swept.counts,
      keys: swept.keys,
      enquiryIds: swept.enquiryIds,
    };
  });

  if (outcome.kind !== "done") return { ok: false, error: outcome.error };
  // After the commit, never inside it: a file cannot be un-deleted if the transaction aborts.
  let files = 0;
  for (const key of outcome.keys) {
    try {
      await getDeps().files.delete(key);
      files++;
    } catch (err) {
      log.error("erase file delete failed", err);
    }
  }
  return { ok: true, counts: { ...outcome.counts, files }, enquiryIds: outcome.enquiryIds };
}

/** The owner declines a request (`legal_hold` or `other`): it closes `refused` and is audited. */
export async function refuseRequest(i: {
  requestId: ObjectId;
  reason: "legal_hold" | "other";
  now: Date;
}): Promise<{ ok: true } | { ok: false; error: "not_found" | "not_open" }> {
  return withTransaction(async (session) => {
    const request: PrivacyRequestDoc | null = await (
      await privacyRequests()
    ).findOne({ _id: i.requestId }, { session });
    if (!request) return { ok: false as const, error: "not_found" as const };
    if (request.status !== "open") return { ok: false as const, error: "not_open" as const };
    await close(i.requestId, "refused", i.reason, i.now, session);
    await appendAudit(
      {
        at: i.now,
        action: "privacy.refuse",
        actor: { type: "system" },
        target: { type: "user", id: request.userId.toHexString() },
        meta: { reason: i.reason },
      },
      { session },
    );
    return { ok: true as const };
  });
}
