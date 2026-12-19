/**
 * The `enquiries` collection (B1): bulk-order enquiries from the store's form. Personal data
 * (DPDP): a buyer's name, phone, email and own words, never logged, audited or put in an error.
 * An enquiry is not tied to an account: it belongs to one only when both its phone and its email
 * are the account's verified ones (`listOwnEnquiries`, `eraseEnquiriesForContacts`).
 * Each one expires `ENQUIRY_TTL_MS` after it was sent. No function reads a clock.
 */
import type { ClientSession, Filter, ObjectId } from "mongodb";
import { getDb } from "../db/client.ts";
import { registerIndexes } from "../db/indexes.ts";
import { withTransaction } from "../db/transaction.ts";
import {
  ENQUIRY_ACK_TYPE,
  ENQUIRY_NOTIFY_TYPE,
  deleteEnquiryEmails,
  enqueueEnquiryEmail,
} from "../notifications/outbox.ts";
import { verifiedDestination } from "../notifications/rules.ts";
import { ENQUIRY_TTL_MS } from "../privacy/inventory.ts";
import type { BulkEnquiryInput } from "./rules.ts";

export const ENQUIRIES_COLLECTION = "enquiries";

registerIndexes(ENQUIRIES_COLLECTION, [
  { key: { expiresAt: 1 }, name: "expiresAt_ttl", expireAfterSeconds: 0 },
  // The privacy export and erase find a customer's enquiries by phone or by email.
  { key: { phone: 1 }, name: "phone" },
  { key: { email: 1 }, name: "email" },
  // The staff list (B1 part 2): one status, newest first, paged by `_id`.
  { key: { status: 1, _id: -1 }, name: "status_id" },
]);

export type EnquiryDoc = {
  _id: ObjectId;
  kind: "bulk";
  name: string;
  /** `+91` and ten digits; null once a privacy erase removed it (the rest is another person's). */
  phone: string | null;
  /** Lowercased; null once a privacy erase removed it. */
  email: string | null;
  request: string;
  productSlug?: string;
  /** False when the inbox cap was reached: no email was queued; the staff list still shows it. */
  notified: boolean;
  /**
   * What became of the inbox email, written back by the sender once it settles for good (B1
   * part 2): `sent`, `failed` (dead or stale) or `not_sent` (skipped: no inbox). Absent while it
   * is queued, or when none was queued (`notified: false`); `emailState` reads both.
   */
  emailOutcome?: "sent" | "failed" | "not_sent";
  /** `handled` is set by staff (B1 part 2). */
  status: "new" | "handled";
  /** Bumped by every staff change; Mark handled sends the one it saw. Absent on older enquiries (0). */
  rev?: number;
  handledAt?: Date;
  /** The staff member's id; the list resolves the name, so none is copied onto the buyer's record. */
  handledBy?: ObjectId;
  createdAt: Date;
  /** TTL: `createdAt` + `ENQUIRY_TTL_MS`. */
  expiresAt: Date;
};

const enquiries = async () => (await getDb()).collection<EnquiryDoc>(ENQUIRIES_COLLECTION);

/**
 * Stores an enquiry and, with `notify`, queues its email to the inbox in the same transaction, so
 * there is a message only if the enquiry committed; with `acknowledge`, the buyer's email too (D1).
 * Returns the new id.
 */
export async function createBulkEnquiry(
  input: Omit<BulkEnquiryInput, "website">,
  now: Date,
  opts: { notify: boolean; acknowledge?: boolean } = { notify: true },
): Promise<ObjectId> {
  const col = await enquiries();
  return withTransaction(async (session) => {
    const doc: Omit<EnquiryDoc, "_id"> = {
      kind: "bulk",
      name: input.name,
      phone: input.phone,
      email: input.email,
      request: input.request,
      ...(input.productSlug ? { productSlug: input.productSlug } : {}),
      notified: opts.notify,
      status: "new",
      rev: 0,
      createdAt: now,
      expiresAt: new Date(now.getTime() + ENQUIRY_TTL_MS),
    };
    const { insertedId } = await col.insertOne(doc as EnquiryDoc, { session });
    const queue = (type: typeof ENQUIRY_NOTIFY_TYPE | typeof ENQUIRY_ACK_TYPE) =>
      enqueueEnquiryEmail({ enquiryId: insertedId, type, now, session });
    if (opts.notify) await queue(ENQUIRY_NOTIFY_TYPE);
    if (opts.acknowledge) await queue(ENQUIRY_ACK_TYPE);
    return insertedId;
  });
}

/** The inbox email's state for staff: the written-back outcome, else queued or never queued. */
export function emailState(e: Pick<EnquiryDoc, "notified" | "emailOutcome">) {
  return e.emailOutcome ?? (e.notified ? "queued" : "not_sent");
}

/** The sender's write-back once an enquiry email settles for good. */
export async function recordEnquiryEmail(
  ids: ObjectId[],
  outcome: NonNullable<EnquiryDoc["emailOutcome"]>,
): Promise<void> {
  if (ids.length === 0) return;
  // The first outcome stands: a late or racing write (a recovered lease after a slow "sent")
  // never overwrites it.
  await (
    await enquiries()
  ).updateMany(
    { _id: { $in: ids }, emailOutcome: { $exists: false } },
    { $set: { emailOutcome: outcome } },
  );
}

export async function findEnquiry(id: ObjectId): Promise<EnquiryDoc | null> {
  return (await enquiries()).findOne({ _id: id });
}

/** Verified contacts of one person; an absent one matches nothing. */
export type Contacts = { phone: string | null; email: string | null };

/** A user's phone and email, each only if verified: what an enquiry is matched on. */
export function verifiedContacts(user: Parameters<typeof verifiedDestination>[0]): Contacts {
  return { phone: verifiedDestination(user, "sms"), email: verifiedDestination(user, "email") };
}

/**
 * An account's own enquiries: both the phone and the email are its verified ones. Anyone can type
 * someone else's phone or email into the form, so one shared contact never makes an enquiry theirs.
 */
function own(c: Contacts): Filter<EnquiryDoc> | null {
  return c.phone && c.email ? { phone: { $eq: c.phone }, email: { $eq: c.email } } : null;
}

/** Enquiries that share one verified contact with the account but are not its own. */
function partial(c: Contacts): Filter<EnquiryDoc>[] {
  const out: Filter<EnquiryDoc>[] = [];
  if (c.phone) out.push({ phone: { $eq: c.phone }, email: { $ne: c.email } });
  if (c.email) out.push({ email: { $eq: c.email }, phone: { $ne: c.phone } });
  return out;
}

/** The account's own enquiries, newest first, at most `limit`, and how many there are in all. */
export async function listOwnEnquiries(
  c: Contacts,
  limit: number,
): Promise<{ docs: EnquiryDoc[]; total: number }> {
  const filter = own(c);
  if (!filter) return { docs: [], total: 0 };
  const col = await enquiries();
  const [docs, total] = await Promise.all([
    col.find(filter).sort({ createdAt: -1 }).limit(limit).toArray(),
    col.countDocuments(filter),
  ]);
  return { docs, total };
}

/** How many enquiries share one verified contact with the account without being its own. */
export async function countPartialEnquiries(c: Contacts): Promise<number> {
  const ors = partial(c);
  return ors.length > 0 ? (await enquiries()).countDocuments({ $or: ors }) : 0;
}

/**
 * The erase's part, in the caller's transaction: deletes the account's own enquiries, and from one
 * that only shares a contact removes that contact (set to null), keeping the other person's record.
 * Their queued and sent emails go too: both for a deleted enquiry, and the acknowledgement for one
 * whose email was this person's.
 * Returns the ids of both kinds: each was also emailed to the inbox, which the operator cleans up
 * by its "Ref:" line (the privacy runbook).
 */
export async function eraseEnquiriesForContacts(
  c: Contacts,
  session: ClientSession,
): Promise<{ deleted: ObjectId[]; scrubbed: ObjectId[] }> {
  const col = await enquiries();
  const ids = async (filter: Filter<EnquiryDoc>) =>
    (await col.find(filter, { session, projection: { _id: 1 } }).toArray()).map((d) => d._id);
  const ownFilter = own(c);
  const deleted = ownFilter ? await ids(ownFilter) : [];
  if (deleted.length > 0) await col.deleteMany({ _id: { $in: deleted } }, { session });
  await deleteEnquiryEmails(deleted, [ENQUIRY_NOTIFY_TYPE, ENQUIRY_ACK_TYPE], session);
  const scrubbed = new Map<string, ObjectId>();
  for (const field of ["phone", "email"] as const) {
    const value = c[field];
    if (!value) continue;
    const hit = await ids({ [field]: { $eq: value } });
    if (hit.length === 0) continue;
    await col.updateMany({ _id: { $in: hit } }, { $set: { [field]: null } }, { session });
    if (field === "email") await deleteEnquiryEmails(hit, [ENQUIRY_ACK_TYPE], session);
    for (const id of hit) scrubbed.set(id.toHexString(), id);
  }
  return { deleted, scrubbed: [...scrubbed.values()] };
}
