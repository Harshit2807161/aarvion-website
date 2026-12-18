/**
 * The `enquiries` collection (B1): bulk-order enquiries from the store's form. Personal data
 * (DPDP): a buyer's name, phone, email and own words, never logged, audited or put in an error.
 * An enquiry is not tied to an account; the privacy export and erase will find a customer's
 * enquiries by their verified phone or email (B1 follow-up), hence the two indexes.
 * Each one expires `ENQUIRY_TTL_MS` after it was sent. No function reads a clock.
 */
import type { ObjectId } from "mongodb";
import { getDb } from "../db/client.ts";
import { registerIndexes } from "../db/indexes.ts";
import { withTransaction } from "../db/transaction.ts";
import { enqueueEnquiryEmail } from "../notifications/outbox.ts";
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
  /** `handled` is set by staff (B1 part 2). */
  status: "new" | "handled";
  createdAt: Date;
  /** TTL: `createdAt` + `ENQUIRY_TTL_MS`. */
  expiresAt: Date;
};

const enquiries = async () => (await getDb()).collection<EnquiryDoc>(ENQUIRIES_COLLECTION);

/**
 * Stores an enquiry and queues its email to the inbox in one transaction, so there is a message
 * if and only if the enquiry committed. Returns the new id.
 */
export async function createBulkEnquiry(
  input: Omit<BulkEnquiryInput, "website">,
  now: Date,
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
      status: "new",
      createdAt: now,
      expiresAt: new Date(now.getTime() + ENQUIRY_TTL_MS),
    };
    const { insertedId } = await col.insertOne(doc as EnquiryDoc, { session });
    await enqueueEnquiryEmail({ enquiryId: insertedId, now, session });
    return insertedId;
  });
}

export async function findEnquiry(id: ObjectId): Promise<EnquiryDoc | null> {
  return (await enquiries()).findOne({ _id: id });
}
