import { MongoServerError, ObjectId } from "mongodb";
import { appendAudit } from "../audit.ts";
import { findUserById } from "../auth/users.ts";
import { getDb } from "../db/client.ts";
import { registerIndexes } from "../db/indexes.ts";
import { withTransaction } from "../db/transaction.ts";
import { PRIVACY_REQUEST_TTL_SEC } from "./inventory.ts";

/**
 * Account deletion requests (DPDP right to erasure). A customer asks; the owner decides with
 * `pnpm privacy` (`erase.ts`). Ids and states only: no name, phone or free text is stored.
 */
export const PRIVACY_REQUESTS_COLLECTION = "privacy_requests";

registerIndexes(PRIVACY_REQUESTS_COLLECTION, [
  // One open request per user. Partial: closed ones pile up.
  {
    key: { userId: 1 },
    name: "userId_open_unique",
    unique: true,
    partialFilterExpression: { status: "open" },
  },
  // `closedAt` is null while open, and a TTL index ignores a non-date. Replaces `closedAt_ttl`
  // (3 years; D1): a changed period needs a new name, and `ensureIndexes` drops the old one.
  {
    key: { closedAt: 1 },
    name: "closedAt_ttl_180d",
    expireAfterSeconds: PRIVACY_REQUEST_TTL_SEC,
  },
  // Serves `getDeleteRequest` (latest request of a user, open or closed, sorted by `createdAt`
  // then `_id`); the partial unique index above cannot, because that query does not filter on
  // `status`. `_id` is in the key so the sort's tiebreak is covered too. Replaces `userId_createdAt`
  // (#417, without `_id`): an index is matched by name, so the new key needs a new name.
  { key: { userId: 1, createdAt: -1, _id: -1 }, name: "userId_createdAt_id" },
]);

export type PrivacyRequestStatus = "open" | "done" | "refused";
export type PrivacyRefusalReason = "open_orders" | "staff_account" | "legal_hold" | "other";

export type PrivacyRequestDoc = {
  _id: ObjectId;
  userId: ObjectId;
  kind: "delete";
  status: PrivacyRequestStatus;
  reason: PrivacyRefusalReason | null;
  createdAt: Date;
  closedAt: Date | null;
};

export const privacyRequests = async () =>
  (await getDb()).collection<PrivacyRequestDoc>(PRIVACY_REQUESTS_COLLECTION);

export type DeleteRequestView = {
  id: string;
  status: PrivacyRequestStatus;
  reason: PrivacyRefusalReason | null;
  createdAt: Date;
  closedAt: Date | null;
};

async function tryOpen(userId: ObjectId, now: Date): Promise<{ id: string; created: boolean }> {
  const role = (await findUserById(userId))?.role ?? "customer";
  return withTransaction(async (session) => {
    const res = await (
      await privacyRequests()
    ).updateOne(
      { userId, status: "open" },
      {
        $setOnInsert: {
          kind: "delete",
          reason: null,
          createdAt: now,
          closedAt: null,
        },
      },
      { upsert: true, session },
    );
    if (res.upsertedId === null) {
      const open = await (
        await privacyRequests()
      ).findOne({ userId, status: "open" }, { session, projection: { _id: 1 } });
      if (!open) throw new Error("privacy_request_vanished");
      return { id: open._id.toHexString(), created: false };
    }
    const id = (res.upsertedId as ObjectId).toHexString();
    await appendAudit(
      {
        at: now,
        action: "privacy.request",
        actor: { type: "user", userId, role },
        target: { type: "user", id: userId.toHexString() },
      },
      { session },
    );
    return { id, created: true };
  });
}

/**
 * Opens the user's deletion request, or returns the one already open (`created: false`). Two
 * racing calls make one request: the loser's upsert hits `userId_open_unique` (E11000), and the one
 * retry finds the winner's. The `privacy.request` audit row commits with the request.
 */
export async function openDeleteRequest(
  userId: ObjectId,
  now: Date,
): Promise<{ id: string; created: boolean }> {
  try {
    return await tryOpen(userId, now);
  } catch (e) {
    if (!(e instanceof MongoServerError && e.code === 11000)) throw e;
    return tryOpen(userId, now);
  }
}

/** The user's latest deletion request (by creation time), or null. */
export async function getDeleteRequest(userId: ObjectId): Promise<DeleteRequestView | null> {
  const doc = await (
    await privacyRequests()
  )
    .find({ userId })
    .sort({ createdAt: -1, _id: -1 })
    .limit(1)
    .next();
  return doc
    ? {
        id: doc._id.toHexString(),
        status: doc.status,
        reason: doc.reason,
        createdAt: doc.createdAt,
        closedAt: doc.closedAt,
      }
    : null;
}
