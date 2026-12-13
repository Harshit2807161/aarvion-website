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
import { ORDERS_COLLECTION, type OrderDoc } from "../orders/orders.ts";
import { PRESCRIPTIONS_COLLECTION, type RxDoc } from "../prescriptions/prescriptions.ts";
import { FINISHED_ORDER_STATUSES, rxReferencedByOrder } from "./kept.ts";
import { privacyRequests, type PrivacyRefusalReason, type PrivacyRequestDoc } from "./requests.ts";

/**
 * The owner's erase (DPDP right to erasure), run by `pnpm privacy erase`. What it deletes and keeps
 * is provisional until the owner's lawyer confirms it (gate G9):
 *
 * - Deleted: the `users` document (identifiers, name, addresses, consents), every session, the
 *   cart, the user's notifications, and every prescription no order references, with its file.
 * - Kept: every order (the sale record: lines, totals, the address snapshot), the prescriptions an
 *   order references (the dispensing record), and the audit rows (ids only).
 * - Refused: `open_orders` while any order is not `delivered` or `cancelled`, or still owes a
 *   refund; `staff_account` for a non-customer role (demote with `pnpm staff` first).
 *
 * Concurrency: a snapshot transaction conflicts only on writes, and a read of "no open orders"
 * is not one. The erase therefore deletes the cart (a write), and every order placement writes
 * that same document in its own transaction (`place.ts`: COD clears it, prepaid marks it), so an
 * erase and a placement running together cannot both commit: the driver retries the loser, which
 * then sees the other's result (an order, or no cart). A cart that did not exist when the erase
 * read it is created by an upsert here, so even that interleaving conflicts.
 */

export type EraseCounts = {
  sessions: number;
  carts: number;
  prescriptions: number;
  notifications: number;
  files: number;
};

export type EraseError = "not_found" | "not_open" | "open_orders" | "staff_account";
export type EraseResult = { ok: true; counts: EraseCounts } | { ok: false; error: EraseError };

type Outcome =
  | { kind: "done"; counts: Omit<EraseCounts, "files">; keys: string[] }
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

async function hasOpenOrder(userId: ObjectId, session: ClientSession): Promise<boolean> {
  const order = await (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION).findOne(
    {
      userId,
      $or: [
        { status: { $nin: [...FINISHED_ORDER_STATUSES] } },
        // A cancelled order whose refund has not finished still needs the customer's account.
        { "payment.status": "refund_pending" },
      ],
    },
    { session, projection: { _id: 1 } },
  );
  return order !== null;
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
      await close(requestId, "done", null, now, session);
      await appendAudit(
        {
          at: now,
          action: "privacy.erase",
          actor: { type: "system" },
          target,
          meta: { sessions: 0, carts: 0, prescriptions: 0, notifications: 0, prescriptionsKept: 0 },
        },
        { session },
      );
      return {
        kind: "done",
        counts: { sessions: 0, carts: 0, prescriptions: 0, notifications: 0 },
        keys: [],
      };
    }

    const refusal =
      user.role !== "customer"
        ? "staff_account"
        : (await hasOpenOrder(userId, session))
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

    const rx = await unreferencedRx(userId, session);
    const prescriptions =
      rx.ids.length === 0
        ? 0
        : (
            await db
              .collection<RxDoc>(PRESCRIPTIONS_COLLECTION)
              .deleteMany({ _id: { $in: rx.ids } }, { session })
          ).deletedCount;
    await db.collection<UserDoc>(USERS_COLLECTION).deleteOne({ _id: userId }, { session });
    // The cart is the write a concurrent placement also makes. Upserting a marker first makes a
    // cart that appeared after this transaction's snapshot conflict too, instead of surviving.
    const carts = db.collection(CARTS_COLLECTION);
    await carts.updateOne({ _id: userId }, { $set: { erasing: now } }, { upsert: true, session });
    const cartsDeleted = (await carts.deleteOne({ _id: userId }, { session })).deletedCount;
    const sessions = await revokeUserSessions(userId, { session });
    const notifications = await deleteNotificationsForUser(userId, session);
    await close(requestId, "done", null, now, session);
    const counts = { sessions, carts: cartsDeleted, prescriptions, notifications };
    await appendAudit(
      {
        at: now,
        action: "privacy.erase",
        actor: { type: "system" },
        target,
        meta: { ...counts, prescriptionsKept: rx.kept },
      },
      { session },
    );
    return { kind: "done", counts, keys: rx.keys };
  });

  if (outcome.kind !== "done") return { ok: false, error: outcome.error };
  // After the commit, never inside it: a file cannot be un-deleted if the transaction aborts.
  let files = 0;
  for (const key of outcome.keys) {
    try {
      await getDeps().files.delete(key);
      files++;
    } catch (err) {
      log.warn("erase file delete failed", { err: err instanceof Error ? err.name : "unknown" });
    }
  }
  return { ok: true, counts: { ...outcome.counts, files } };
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
