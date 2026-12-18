/**
 * The `enquiries` collection (B1): bulk-order enquiries from the store's form. Personal data
 * (DPDP): a buyer's name, phone, email and own words, never logged, audited or put in an error.
 * An enquiry is not tied to an account; the privacy export and erase find a customer's enquiries
 * by their verified phone or email (`listEnquiriesForContacts`, `deleteEnquiriesForContacts`).
 * Each one expires `ENQUIRY_TTL_MS` after it was sent. No function reads a clock.
 */
import type { ClientSession, Filter, ObjectId } from "mongodb";
import { getDb } from "../db/client.ts";
import { registerIndexes } from "../db/indexes.ts";
import { withTransaction } from "../db/transaction.ts";
import { enqueueEnquiryEmail } from "../notifications/outbox.ts";
import { verifiedDestination } from "../notifications/rules.ts";
import { ENQUIRY_TTL_MS } from "../privacy/inventory.ts";
import type { BulkEnquiryInput } from "./rules.ts";

export const ENQUIRIES_COLLECTION = "enquiries";

registerIndexes(ENQUIRIES_COLLECTION, [
  { key: { expiresAt: 1 }, name: "expiresAt_ttl", expireAfterSeconds: 0 },
  // The privacy export and erase find a customer's enquiries by phone or by email.
  { key: { phone: 1 }, name: "phone" },
  { key: { email: 1 }, name: "email" },
]);

export type EnquiryDoc = {
  _id: ObjectId;
  kind: "bulk";
  name: string;
  /** `+91` and ten digits. */
  phone: string;
  /** Lowercased. */
  email: string;
  request: string;
  productSlug?: string;
  /** False when the inbox cap was reached: no email was queued; the staff list still shows it. */
  notified: boolean;
  /** `handled` is set by staff (B1 part 2). */
  status: "new" | "handled";
  createdAt: Date;
  /** TTL: `createdAt` + `ENQUIRY_TTL_MS`. */
  expiresAt: Date;
};

const enquiries = async () => (await getDb()).collection<EnquiryDoc>(ENQUIRIES_COLLECTION);

/**
 * Stores an enquiry and, with `notify`, queues its email to the inbox in the same transaction, so
 * there is a message only if the enquiry committed. Returns the new id.
 */
export async function createBulkEnquiry(
  input: Omit<BulkEnquiryInput, "website">,
  now: Date,
  opts: { notify: boolean } = { notify: true },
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
      createdAt: now,
      expiresAt: new Date(now.getTime() + ENQUIRY_TTL_MS),
    };
    const { insertedId } = await col.insertOne(doc as EnquiryDoc, { session });
    if (opts.notify) await enqueueEnquiryEmail({ enquiryId: insertedId, now, session });
    return insertedId;
  });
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

function byContacts(c: Contacts): Filter<EnquiryDoc> | null {
  const or: Filter<EnquiryDoc>[] = [];
  if (c.phone) or.push({ phone: { $eq: c.phone } });
  if (c.email) or.push({ email: { $eq: c.email.toLowerCase() } });
  return or.length > 0 ? { $or: or } : null;
}

/** The enquiries sent with this phone or email, newest first, at most `limit`. */
export async function listEnquiriesForContacts(c: Contacts, limit: number): Promise<EnquiryDoc[]> {
  const filter = byContacts(c);
  if (!filter) return [];
  return (await enquiries()).find(filter).sort({ createdAt: -1 }).limit(limit).toArray();
}

/** How many enquiries were sent with this phone or email. */
export async function countEnquiriesForContacts(c: Contacts): Promise<number> {
  const filter = byContacts(c);
  return filter ? (await enquiries()).countDocuments(filter) : 0;
}

/** Deletes the enquiries sent with this phone or email, in the caller's transaction. */
export async function deleteEnquiriesForContacts(
  c: Contacts,
  session: ClientSession,
): Promise<number> {
  const filter = byContacts(c);
  if (!filter) return 0;
  return (await (await enquiries()).deleteMany(filter, { session })).deletedCount;
}
