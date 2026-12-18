import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as LIST } from "@/app/api/admin/enquiries/route";
import { POST as HANDLED } from "@/app/api/admin/enquiries/[id]/handled/route";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import { ENQUIRIES_COLLECTION, createBulkEnquiry } from "@/server/enquiries/enquiries";
import { resetEnvForTests } from "@/server/env";
import { NOTIFICATIONS_COLLECTION } from "@/server/notifications/outbox";
import { SEND_LEASE_MS, STALE_AFTER_MS, TOTAL_SENDS } from "@/server/notifications/rules";
import { sendDueNotifications } from "@/server/notifications/send";
import { ProviderError } from "@/server/providers/provider-error";
import type { EmailProvider } from "@/server/providers/types";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { getReq, jsonPost } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedStaff } from "../helpers/staff";

/** The staff Enquiries list (B1 part 2): the audited read, Mark handled and the email state. */
const AUDIT = "audit_logs";
let clock: ReturnType<typeof installClock>;
let emailImpl: () => Promise<{ providerMessageId: string }>;
const email: EmailProvider = { kind: "resend", send: () => emailImpl() };

beforeAll(async () => {
  vi.stubEnv("ENQUIRY_INBOX", "bulk@aarvion.example");
  resetEnvForTests();
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  resetEnvForTests();
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  resetDepsForTests();
  clock = installClock("2026-12-18T05:00:00Z");
  emailImpl = async () => ({ providerMessageId: "em_1" });
  setDepsForTests({ email });
  await clearCollections(
    ENQUIRIES_COLLECTION,
    NOTIFICATIONS_COLLECTION,
    USERS_COLLECTION,
    SESSIONS_COLLECTION,
    RATE_LIMITS_COLLECTION,
    AUDIT,
  );
});

const enquiry = (n = 0, notify = true) =>
  createBulkEnquiry(
    {
      name: `Buyer ${n}`,
      phone: `+9198765432${String(n).padStart(2, "0")}`,
      email: `buyer${n}@example.com`,
      request: `Forty packs a month, enquiry ${n}.`,
      productSlug: "sacuwin-100",
    },
    clock.now(),
    { notify },
  );
const list = async (cookie: string, query = "") =>
  LIST(getReq(`/api/admin/enquiries${query}`, { cookie }));
const handled = (cookie: string, id: string, body: unknown, opts = {}) =>
  HANDLED(jsonPost(`/api/admin/enquiries/${id}/handled`, body, { cookie, ...opts }), {
    params: Promise.resolve({ id }),
  });
const audit = async (action: string) =>
  (await getDb()).collection(AUDIT).find({ action }).toArray();
type Row = { id: string; rev: number; status: string; email: string; name: string };

describe("GET /api/admin/enquiries", () => {
  it("is 401 signed out and 403 for a pharmacist, with no audit row", async () => {
    expect((await LIST(getReq("/api/admin/enquiries"))).status).toBe(401);
    const { cookie } = await seedStaff("pharmacist");
    expect((await list(cookie)).status).toBe(403);
    expect(await audit("enquiry.list")).toEqual([]);
  });

  it("lists new enquiries newest first for operations, no-store, and audits the read", async () => {
    const { user, cookie } = await seedStaff("operations");
    await enquiry(1);
    clock.advance(1000);
    await enquiry(2);
    const res = await list(cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { rows: Row[]; next: string | null };
    expect(body.rows.map((r) => r.name)).toEqual(["Buyer 2", "Buyer 1"]);
    expect(body.rows[0]).toMatchObject({
      rev: 0,
      status: "new",
      phone: "+919876543202",
      email: "buyer2@example.com",
      request: "Forty packs a month, enquiry 2.",
      productSlug: "sacuwin-100",
      emailState: "queued",
      handledAt: null,
    });
    expect(body.next).toBeNull();
    const [row, ...more] = await audit("enquiry.list");
    expect(more).toEqual([]);
    expect(row).toMatchObject({
      actor: { type: "user", userId: user._id, role: "operations" },
      meta: { status: "new", count: 2, ids: body.rows.map((r) => r.id).join(",") },
    });
    expect(JSON.stringify(row)).not.toMatch(/buyer|Buyer|98765/);
  });

  it("pages 50 at a time with an after cursor, and filters by status", async () => {
    const { cookie } = await seedStaff("admin");
    for (let i = 0; i < 52; i++) {
      await enquiry(i % 100);
      clock.advance(1000);
    }
    const first = (await (await list(cookie)).json()) as { rows: Row[]; next: string };
    expect(first.rows).toHaveLength(50);
    const second = (await (await list(cookie, `?after=${first.next}`)).json()) as {
      rows: Row[];
      next: string | null;
    };
    expect(second.rows.map((r) => r.name)).toEqual(["Buyer 1", "Buyer 0"]);
    expect(second.next).toBeNull();
    const handledOnly = (await (await list(cookie, "?status=handled")).json()) as { rows: Row[] };
    expect(handledOnly.rows).toEqual([]);
    expect((await list(cookie, "?status=nope")).status).toBe(400);
    expect((await list(cookie, "?after=xyz")).status).toBe(400);
  });

  it("shows the email state: not sent over the cap, sent, failed when dead or stale", async () => {
    const capped = await enquiry(1, false);
    const ok = await enquiry(2);
    await sendDueNotifications({ now: clock.now() });
    emailImpl = async () => {
      throw new ProviderError("permanent", 400, "rejected");
    };
    const dead = await enquiry(3);
    await sendDueNotifications({ now: clock.now() });
    const stale = await enquiry(4);
    clock.advance(STALE_AFTER_MS);
    await sendDueNotifications({ now: clock.now() });
    const { cookie } = await seedStaff("operations"); // signed in now: 48 h idles a session out
    const rows = ((await (await list(cookie)).json()) as { rows: Row[] }).rows;
    const state = (id: ObjectId) =>
      (rows.find((r) => r.id === id.toHexString()) as unknown as { emailState: string }).emailState;
    expect(state(capped)).toBe("not_sent");
    expect(state(ok)).toBe("sent");
    expect(state(dead)).toBe("failed");
    expect(state(stale)).toBe("failed");
  });

  it("marks an email whose lease ran out after its last send as failed", async () => {
    const { cookie } = await seedStaff("operations");
    const id = await enquiry(1);
    await (
      await getDb()
    )
      .collection(NOTIFICATIONS_COLLECTION)
      .updateOne(
        { enquiryId: id },
        { $set: { status: "sending", attempts: TOTAL_SENDS, leaseUntil: clock.now() } },
      );
    clock.advance(SEND_LEASE_MS);
    await sendDueNotifications({ now: clock.now() });
    const [row] = ((await (await list(cookie)).json()) as { rows: Row[] }).rows;
    expect(row).toMatchObject({ emailState: "failed" });
  });
});

describe("POST /api/admin/enquiries/[id]/handled", () => {
  it("marks it handled once, bumps rev and audits it", async () => {
    const { user, cookie } = await seedStaff("operations");
    const id = (await enquiry(1)).toHexString();
    const res = await handled(cookie, id, { expectedRev: 0 });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect((await res.json()).enquiry).toMatchObject({
      id,
      rev: 1,
      status: "handled",
      handledAt: clock.now().toISOString(),
      handledBy: user.staff!.displayName,
    });
    // The buyer's record keeps the staff member's id only; the name is resolved when listed.
    const stored = await (await getDb()).collection(ENQUIRIES_COLLECTION).findOne({});
    expect(stored!.handledBy).toEqual(user._id);
    const listed = (await (await list(cookie, "?status=handled")).json()) as { rows: Row[] };
    expect(listed.rows[0]).toMatchObject({ handledBy: user.staff!.displayName });
    const [row] = await audit("enquiry.handled");
    expect(row).toMatchObject({ target: { type: "enquiry", id }, actor: { userId: user._id } });
    const again = await handled(cookie, id, { expectedRev: 0 });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: "stale", enquiry: { rev: 1 } });
    expect(await audit("enquiry.handled")).toHaveLength(1);
  });

  it("refuses a foreign Origin, a signed-out call, a pharmacist and a bad id or body", async () => {
    const id = (await enquiry(1)).toHexString();
    const { cookie } = await seedStaff("admin");
    expect(
      (await handled(cookie, id, { expectedRev: 0 }, { origin: "https://evil.example" })).status,
    ).toBe(403);
    expect((await handled("", id, { expectedRev: 0 })).status).toBe(401);
    const ph = await seedStaff("pharmacist");
    expect((await handled(ph.cookie, id, { expectedRev: 0 })).status).toBe(403);
    expect((await handled(cookie, "nope", { expectedRev: 0 })).status).toBe(404);
    expect((await handled(cookie, new ObjectId().toHexString(), { expectedRev: 0 })).status).toBe(
      404,
    );
    expect((await handled(cookie, id, { expectedRev: -1 })).status).toBe(400);
    const doc = await (await getDb()).collection(ENQUIRIES_COLLECTION).findOne({});
    expect(doc).toMatchObject({ status: "new" });
  });
});
