import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import "@/server/db/register-all";
import { resetDepsForTests } from "@/server/deps";
import { ENQUIRIES_COLLECTION, createBulkEnquiry } from "@/server/enquiries/enquiries";
import { NOTIFICATIONS_COLLECTION } from "@/server/notifications/outbox";
import { eraseUser } from "@/server/privacy/erase";
import { ENQUIRY_EXPORT_MAX, buildExport } from "@/server/privacy/export";
import { PRIVACY_REQUESTS_COLLECTION, openDeleteRequest } from "@/server/privacy/requests";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { signedIn } from "../helpers/session";

// An enquiry belongs to an account only when both its phone and its email are the account's
// verified ones. One that shares only one verified contact is counted in the export, never shown,
// and the erase removes just that contact from it. Unverified contacts match nothing.
const PHONE = "+919812345678";
let clock: ReturnType<typeof installClock>;

beforeAll(async () => {
  await startMemoryReplSet();
}, 120_000);
afterAll(async () => {
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  clock = installClock("2026-12-17T05:00:00Z");
  await clearCollections(
    USERS_COLLECTION,
    SESSIONS_COLLECTION,
    ENQUIRIES_COLLECTION,
    NOTIFICATIONS_COLLECTION,
    PRIVACY_REQUESTS_COLLECTION,
    "audit_logs",
  );
});

const enquiry = (phone: string, email: string, request = "Forty packs a month, please.") =>
  createBulkEnquiry({ name: "Asha Verma", phone, email, request }, clock.now());
const remaining = async () =>
  (await getDb()).collection(ENQUIRIES_COLLECTION).find().sort({ _id: 1 }).toArray();

/** A customer whose verified phone is PHONE and whose verified email is `asha@example.com`. */
async function customer() {
  const { user } = await signedIn({ phone: PHONE });
  await (
    await getDb()
  )
    .collection(USERS_COLLECTION)
    .updateOne(
      { _id: user._id },
      { $set: { email: "asha@example.com", emailVerifiedAt: clock.now() } },
    );
  return user;
}

const OTHER =
  "1 other enquiry uses your phone number or email address with someone else’s details; contact us if you need it.";
const erase = async (userId: ObjectId) => {
  const { id } = await openDeleteRequest(userId, clock.now());
  return eraseUser({ requestId: new ObjectId(id), now: clock.now() });
};

describe("enquiries in the privacy export and erase", () => {
  it("exports and erases an enquiry whose phone and email are both the account's", async () => {
    const user = await customer();
    await enquiry(PHONE, "asha@example.com", "Sent with both of my contacts.");
    const other = await enquiry("+919000000002", "someone@example.com");
    const body = await buildExport(user._id, clock.now());
    expect(body.enquiries).toEqual([
      {
        name: "Asha Verma",
        phone: PHONE,
        email: "asha@example.com",
        request: "Sent with both of my contacts.",
        productSlug: null,
        status: "new",
        createdAt: "2026-12-17T05:00:00.000Z",
      },
    ]);
    expect(body.enquiriesNote).toBeNull();
    expect(body.enquiriesOtherNote).toBeNull();
    const own = (await remaining()).find((d) => d.phone === PHONE)!._id.toHexString();
    expect(await erase(user._id)).toMatchObject({
      ok: true,
      counts: { enquiries: 1, enquiriesScrubbed: 0 },
      enquiryIds: { deleted: [own], scrubbed: [] },
    });
    expect((await remaining()).map((d) => d._id)).toEqual([other]);
  });

  it("counts a phone-only match without showing it, and the erase removes only the phone", async () => {
    const user = await customer();
    const id = await enquiry(PHONE, "clinic@example.com", "Someone else's request text.");
    const body = await buildExport(user._id, clock.now());
    expect(body.enquiries).toEqual([]);
    expect(body.enquiriesOtherNote).toBe(OTHER);
    expect(JSON.stringify(body)).not.toMatch(/clinic@|Someone else/);
    expect(await erase(user._id)).toMatchObject({
      ok: true,
      counts: { enquiries: 0, enquiriesScrubbed: 1 },
      enquiryIds: { deleted: [], scrubbed: [id.toHexString()] },
    });
    const [doc] = await remaining();
    expect(doc).toMatchObject({ _id: id, phone: null, email: "clinic@example.com" });
  });

  it("counts an email-only match without showing it, and the erase removes only the email", async () => {
    const user = await customer();
    const id = await enquiry("+919000000001", "asha@example.com", "Someone else's request text.");
    const body = await buildExport(user._id, clock.now());
    expect(body.enquiries).toEqual([]);
    expect(body.enquiriesOtherNote).toBe(OTHER);
    await erase(user._id);
    const [doc] = await remaining();
    expect(doc).toMatchObject({ _id: id, phone: "+919000000001", email: null });
  });

  it("the erase removes the messages that could reach or name the person, and no one else's", async () => {
    const user = await customer();
    const make = async (phone: string, email: string) =>
      (
        await createBulkEnquiry(
          { name: "Asha Verma", phone, email, request: "Forty packs a month, please." },
          clock.now(),
          { notify: true, acknowledge: true },
        )
      ).toHexString();
    await make(PHONE, "asha@example.com"); // own: both rows go with the enquiry
    const byEmail = await make("+919000000001", "asha@example.com"); // their address: no ack stays
    const byPhone = await make(PHONE, "clinic@example.com"); // another person's address: kept
    await erase(user._id);
    const keys = (await (await getDb()).collection(NOTIFICATIONS_COLLECTION).find().toArray())
      .map((m) => m.dedupeKey as string)
      .toSorted();
    expect(keys).toEqual(
      [`enquiry:${byEmail}:email`, `enquiry:${byPhone}:ack`, `enquiry:${byPhone}:email`].toSorted(),
    );
  });

  it("matches nothing on an unverified contact", async () => {
    const { user } = await signedIn({ phone: PHONE });
    await (
      await getDb()
    )
      .collection(USERS_COLLECTION)
      .updateOne({ _id: user._id }, { $set: { email: "asha@example.com" } });
    // Both contacts are the user's, but the email is not verified: not theirs, only a phone match.
    const id = await enquiry(PHONE, "asha@example.com");
    const other = await enquiry("+919000000001", "asha@example.com");
    const body = await buildExport(user._id, clock.now());
    expect(body.enquiries).toEqual([]);
    expect(body.enquiriesOtherNote).toBe(OTHER);
    await erase(user._id);
    const docs = await remaining();
    expect(docs).toEqual([
      expect.objectContaining({ _id: id, phone: null, email: "asha@example.com" }),
      expect.objectContaining({ _id: other, phone: "+919000000001", email: "asha@example.com" }),
    ]);
  });

  it("exports at most the newest ENQUIRY_EXPORT_MAX of the account's own, with a note, never a 409", async () => {
    const user = await customer();
    const col = (await getDb()).collection(ENQUIRIES_COLLECTION);
    await col.insertMany(
      Array.from({ length: ENQUIRY_EXPORT_MAX + 3 }, (_, i) => ({
        kind: "bulk",
        name: "Asha Verma",
        phone: PHONE,
        email: "asha@example.com",
        request: `Enquiry number ${i}`,
        notified: true,
        status: "new",
        createdAt: new Date(clock.now().getTime() + i * 1000),
        expiresAt: new Date(clock.now().getTime() + 86_400_000),
      })),
    );
    const body = await buildExport(user._id, clock.now());
    expect(body.enquiries).toHaveLength(ENQUIRY_EXPORT_MAX);
    expect(body.enquiries[0]!.request).toBe(`Enquiry number ${ENQUIRY_EXPORT_MAX + 2}`);
    expect(body.enquiriesNote).toBe("3 older enquiries not included");
    await (
      await getDb()
    )
      .collection(ENQUIRIES_COLLECTION)
      .deleteOne({ request: "Enquiry number 0" });
    await (
      await getDb()
    )
      .collection(ENQUIRIES_COLLECTION)
      .deleteOne({ request: "Enquiry number 1" });
    expect((await buildExport(user._id, clock.now())).enquiriesNote).toBe(
      "1 older enquiry not included",
    );
  });
});
