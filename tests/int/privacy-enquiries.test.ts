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
import { ENQUIRY_EXPORT_MAX, NOT_ON_ACCOUNT, buildExport } from "@/server/privacy/export";
import { PRIVACY_REQUESTS_COLLECTION, openDeleteRequest } from "@/server/privacy/requests";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { signedIn } from "../helpers/session";

// An enquiry is not tied to an account: the export and the erase find a customer's enquiries by
// the account's verified phone or email, never by an unverified one.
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

describe("enquiries in the privacy export and erase", () => {
  it("exports the enquiries sent with the verified phone or email, and no one else's", async () => {
    const user = await customer();
    await enquiry(PHONE, "other@example.com", "Sent with my phone, to a clinic email.");
    clock.advance(1000);
    await enquiry("+919000000001", "asha@example.com");
    await enquiry("+919000000002", "someone@example.com");
    clock.advance(1000);
    await enquiry(PHONE, "asha@example.com", "Sent with both of my contacts.");
    const body = await buildExport(user._id, clock.now());
    // Only a contact that is the account's own is shown; the name needs both to match.
    expect(body.enquiries).toEqual([
      {
        name: "Asha Verma",
        phone: PHONE,
        email: "asha@example.com",
        request: "Sent with both of my contacts.",
        productSlug: null,
        status: "new",
        createdAt: "2026-12-17T05:00:02.000Z",
      },
      {
        name: NOT_ON_ACCOUNT,
        phone: NOT_ON_ACCOUNT,
        email: "asha@example.com",
        request: "Forty packs a month, please.",
        productSlug: null,
        status: "new",
        createdAt: "2026-12-17T05:00:01.000Z",
      },
      expect.objectContaining({
        name: NOT_ON_ACCOUNT,
        phone: PHONE,
        email: NOT_ON_ACCOUNT,
        request: "Sent with my phone, to a clinic email.",
      }),
    ]);
    expect(body.enquiriesNote).toBeNull();
  });

  it("exports at most the newest ENQUIRY_EXPORT_MAX, says how many it left out, and never refuses", async () => {
    const user = await customer();
    const col = (await getDb()).collection(ENQUIRIES_COLLECTION);
    await col.insertMany(
      Array.from({ length: ENQUIRY_EXPORT_MAX + 3 }, (_, i) => ({
        kind: "bulk",
        name: "Someone Else",
        phone: PHONE,
        email: "x@example.com",
        request: `Enquiry number ${i}`,
        status: "new",
        createdAt: new Date(clock.now().getTime() + i * 1000),
        expiresAt: new Date(clock.now().getTime() + 86_400_000),
      })),
    );
    const body = await buildExport(user._id, clock.now());
    expect(body.enquiries).toHaveLength(ENQUIRY_EXPORT_MAX);
    expect(body.enquiries[0]!.request).toBe(`Enquiry number ${ENQUIRY_EXPORT_MAX + 2}`);
    expect(body.enquiriesNote).toBe("3 older enquiries not included");
  });

  it("does not export or erase on an unverified email", async () => {
    const { user } = await signedIn({ phone: PHONE });
    await (
      await getDb()
    )
      .collection(USERS_COLLECTION)
      .updateOne({ _id: user._id }, { $set: { email: "asha@example.com" } });
    const other = await enquiry("+919000000001", "asha@example.com");
    expect((await buildExport(user._id, clock.now())).enquiries).toEqual([]);
    const { id } = await openDeleteRequest(user._id, clock.now());
    const res = await eraseUser({ requestId: new ObjectId(id), now: clock.now() });
    expect(res).toMatchObject({ ok: true, counts: { enquiries: 0 } });
    expect((await remaining()).map((d) => d._id)).toEqual([other]);
  });

  it("erases them with the account and counts them", async () => {
    const user = await customer();
    await enquiry(PHONE, "x@example.com");
    await enquiry("+919000000001", "asha@example.com");
    const kept = await enquiry("+919000000002", "someone@example.com");
    const { id } = await openDeleteRequest(user._id, clock.now());
    const res = await eraseUser({ requestId: new ObjectId(id), now: clock.now() });
    expect(res).toMatchObject({ ok: true, counts: { enquiries: 2 } });
    expect((await remaining()).map((d) => d._id)).toEqual([kept]);
  });
});
