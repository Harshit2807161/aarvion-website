import { ObjectId } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as LIST } from "@/app/api/admin/notifications/route";
import { POST as RESEND } from "@/app/api/admin/notifications/[id]/resend/route";
import { GET as FOR_ORDER } from "@/app/api/admin/orders/[number]/notifications/route";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION, type UserDoc } from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import {
  NOTIFICATIONS_COLLECTION,
  countDeadNotifications,
  requeueNotification,
  type NotificationDoc,
} from "@/server/notifications/outbox";
import { sendDueNotifications } from "@/server/notifications/send";
import { ORDERS_COLLECTION } from "@/server/orders/orders";
import { OUTBOX_COLLECTION } from "@/server/providers/outbox";
import type { EmailProvider, SmsProvider } from "@/server/providers/types";
import { maskPhone } from "@/server/security/mask";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { getReq, jsonPost } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedNotification } from "../helpers/notify";
import { seedOrder } from "../helpers/orders";
import { seedStaff } from "../helpers/staff";

/** Dead-letter notifications for staff (Task D13): list, per-order view and the audited resend. */
const AUDIT = "audit_logs";
const PHONE = "+919812345678";
const EMAIL = "customer.private@example.com";
const CONFIRM_TEXT = { confirmUnknownSms: true };
let clock: ReturnType<typeof installClock>;
let sent: { sms: unknown[]; email: unknown[] };
let logs: ReturnType<typeof vi.spyOn>[] = [];
let shopper: UserDoc | undefined;

const sms: SmsProvider = {
  kind: "msg91",
  send: async (m) => (sent.sms.push(m), { providerMessageId: `sms_${sent.sms.length}` }),
};
const email: EmailProvider = {
  kind: "resend",
  send: async (m) => (sent.email.push(m), { providerMessageId: `em_${sent.email.length}` }),
};

beforeAll(async () => {
  vi.stubEnv("APP_URL", "https://x.test");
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
  setDepsForTests({ sms, email });
  clock = installClock("2026-12-01T05:00:00Z");
  sent = { sms: [], email: [] };
  shopper = undefined;
  await clearCollections(
    NOTIFICATIONS_COLLECTION,
    ORDERS_COLLECTION,
    USERS_COLLECTION,
    SESSIONS_COLLECTION,
    RATE_LIMITS_COLLECTION,
    OUTBOX_COLLECTION,
    AUDIT,
  );
  logs = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );
});
afterEach(() => {
  const logged = JSON.stringify(logs.flatMap((s) => s.mock.calls));
  vi.restoreAllMocks();
  expect(logged).not.toContain(PHONE);
  expect(logged).not.toContain(EMAIL);
});

const col = async () => (await getDb()).collection<NotificationDoc>(NOTIFICATIONS_COLLECTION);
const get = async (id: ObjectId) => (await (await col()).findOne({ _id: id }))!;
const audits = async () =>
  (await getDb()).collection(AUDIT).find({ action: "notify.resend" }).toArray();

/** The order's customer, with a phone and an email on file (the sender reads them at send time). */
async function customer(): Promise<UserDoc> {
  if (shopper) return shopper;
  const now = clock.now();
  const user: UserDoc = {
    _id: new ObjectId(),
    phone: PHONE,
    phoneVerifiedAt: now,
    email: EMAIL,
    emailVerifiedAt: now,
    role: "customer",
    createdAt: now,
    updatedAt: now,
    lastLoginAt: now,
  };
  await (await getDb()).collection<UserDoc>(USERS_COLLECTION).insertOne(user);
  shopper = user;
  return user;
}

async function dead(o: Partial<NotificationDoc> = {}, user?: UserDoc) {
  const u = user ?? (await customer());
  const order = await seedOrder({ userId: u._id });
  const n = await seedNotification(clock.now(), {
    orderId: order._id,
    userId: u._id,
    channel: "email",
    status: "dead",
    attempts: 3,
    lastError: "permanent",
    ...o,
  });
  return { n, order, user: u };
}

const resend = (id: ObjectId | string, body: unknown, cookie?: string, origin?: string | null) =>
  RESEND(
    jsonPost(`/api/admin/notifications/${id}/resend`, body, {
      ...(cookie ? { cookie } : {}),
      ...(origin === undefined ? {} : { origin }),
    }),
    { params: Promise.resolve({ id: String(id) }) },
  );
const list = (qs: string, cookie?: string) =>
  LIST(getReq(`/api/admin/notifications${qs}`, cookie ? { cookie } : {}));
const staff = async () => (await seedStaff("operations")).user;

describe("requeueNotification", () => {
  it("copies a dead email into a pending :r1 row that the sender sends once; a second resend is already_resent", async () => {
    const { n } = await dead();
    const ops = await staff();
    const opsCtx = { staff: { actor: { type: "user" as const, userId: ops._id, role: ops.role } } };
    const res = await requeueNotification({
      id: n._id,
      confirmUnknownSms: false,
      staff: opsCtx.staff,
      now: clock.now(),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error();
    const copy = await get(new ObjectId(res.newId));
    expect(copy).toMatchObject({
      dedupeKey: `${n.dedupeKey}:r1`,
      status: "pending",
      attempts: 0,
      lastError: null,
      channel: "email",
      type: n.type,
      orderId: n.orderId,
    });
    expect(copy.dedupeKey).toMatch(/:email:r1$/);
    expect(copy.nextAttemptAt).toEqual(clock.now());
    expect(copy.expiresAt.getTime()).toBeGreaterThan(clock.now().getTime());
    expect(await get(n._id)).toMatchObject({ resends: 1, resentAs: copy._id });

    await sendDueNotifications({ now: clock.now() });
    expect(sent.email).toHaveLength(1);
    await sendDueNotifications({ now: clock.now() });
    expect(sent.email).toHaveLength(1);

    const again = await requeueNotification({
      id: n._id,
      confirmUnknownSms: false,
      staff: opsCtx.staff,
      now: clock.now(),
    });
    expect(again).toEqual({ ok: false, error: "already_resent" });
  });
});

describe("POST /api/admin/notifications/[id]/resend", () => {
  it("resends a dead email as operations: 200 with the new id, one notify.resend audit row", async () => {
    const { n } = await dead({ lastError: "retryable" });
    const { cookie, user } = await seedStaff("operations");
    const res = await resend(n._id, { confirmUnknownSms: false }, cookie);
    expect(res.status).toBe(200);
    const { newId } = await res.json();
    expect(newId).toEqual(expect.any(String));
    expect((await get(new ObjectId(newId))).dedupeKey).toBe(`${n.dedupeKey}:r1`);
    expect(await audits()).toEqual([
      expect.objectContaining({
        actor: { type: "user", userId: user._id, role: "operations" },
        target: { type: "notification", id: n._id.toHexString() },
        meta: {
          notificationId: n._id.toHexString(),
          type: n.type,
          channel: "email",
          confirmedUnknown: false,
          copyId: newId,
        },
      }),
    ]);
  });

  it("needs the explicit confirmation for an outcome_unknown SMS and for an outcome_unknown email", async () => {
    const { cookie } = await seedStaff("operations");
    for (const channel of ["sms", "email"] as const) {
      const { n } = await dead({ channel, lastError: "outcome_unknown" });
      const refused = await resend(n._id, { confirmUnknownSms: false }, cookie);
      expect(refused.status).toBe(409);
      expect(await refused.json()).toEqual({ error: "confirm_required" });
      expect(await get(n._id)).toMatchObject({ status: "dead" });
      expect((await get(n._id)).resentAs).toBeUndefined();
      expect((await get(n._id)).resends).toBeUndefined();
      const ok = await resend(n._id, CONFIRM_TEXT, cookie);
      expect(ok.status).toBe(200);
    }
    const rows = await audits();
    expect(rows).toHaveLength(2);
    expect(rows[0]!.meta).toMatchObject({ confirmedUnknown: true });
  });

  it("refuses a sent row (not_dead), a stale row, an unknown id and a malformed one", async () => {
    const { cookie } = await seedStaff("operations");
    const { n: sentRow } = await dead({ status: "sent" });
    const { n: stale } = await dead({ lastError: "stale" });
    const a = await resend(sentRow._id, { confirmUnknownSms: true }, cookie);
    expect([a.status, await a.json()]).toEqual([409, { error: "not_dead" }]);
    const b = await resend(stale._id, { confirmUnknownSms: true }, cookie);
    expect([b.status, await b.json()]).toEqual([409, { error: "stale" }]);
    expect((await resend(new ObjectId(), { confirmUnknownSms: true }, cookie)).status).toBe(404);
    expect((await resend("nope", { confirmUnknownSms: true }, cookie)).status).toBe(404);
    expect(await audits()).toHaveLength(0);
    expect(await (await col()).countDocuments()).toBe(2);
  });

  it("keys a resend of a resent copy off the original: :r2, and the original counts both", async () => {
    const { n } = await dead();
    const { cookie } = await seedStaff("operations");
    const first = await (await resend(n._id, { confirmUnknownSms: false }, cookie)).json();
    await (
      await col()
    ).updateOne(
      { _id: new ObjectId(first.newId) },
      { $set: { status: "dead", lastError: "permanent" } },
    );
    const second = await resend(first.newId, { confirmUnknownSms: false }, cookie);
    expect(second.status).toBe(200);
    const copy2 = await get(new ObjectId((await second.json()).newId));
    expect(copy2.dedupeKey).toBe(`${n.dedupeKey}:r2`);
    expect(await get(n._id)).toMatchObject({ resends: 2 });
    // The first copy cannot be resent twice either.
    expect((await resend(first.newId, { confirmUnknownSms: false }, cookie)).status).toBe(409);
  });

  it("refuses a row whose original is 48 h old or more as stale, even if its error is not stale", async () => {
    const { cookie } = await seedStaff("operations");
    const H = 3_600_000;
    const { n: old } = await dead({ createdAt: new Date(clock.now().getTime() - 48 * H) });
    const res = await resend(old._id, { confirmUnknownSms: true }, cookie);
    expect([res.status, await res.json()]).toEqual([409, { error: "stale" }]);
    const rows = (await (await list("?status=dead", cookie)).json()).rows;
    expect(rows[0]).toMatchObject({ canResend: false });
    // A copy keeps its original's age, so a chain cannot extend the window.
    const { n } = await dead({ createdAt: new Date(clock.now().getTime() - 47 * H) });
    const copy = await (await resend(n._id, { confirmUnknownSms: false }, cookie)).json();
    await (
      await col()
    ).updateOne(
      { _id: new ObjectId(copy.newId) },
      { $set: { status: "dead", lastError: "permanent" } },
    );
    clock.advance(2 * H);
    const fresh = await seedStaff("operations"); // the first session idled out
    const late = await resend(copy.newId, { confirmUnknownSms: false }, fresh.cookie);
    expect([late.status, await late.json()]).toEqual([409, { error: "stale" }]);
  });

  it("allows three resends per original and refuses the fourth with resend_limit", async () => {
    const { n } = await dead();
    const { cookie } = await seedStaff("operations");
    let id: ObjectId | string = n._id;
    for (let i = 1; i <= 3; i++) {
      const res = await resend(id, { confirmUnknownSms: false }, cookie);
      expect(res.status).toBe(200);
      id = (await res.json()).newId as string;
      await (
        await col()
      ).updateOne({ _id: new ObjectId(id) }, { $set: { status: "dead", lastError: "permanent" } });
    }
    const fourth = await resend(id, { confirmUnknownSms: false }, cookie);
    expect([fourth.status, await fourth.json()]).toEqual([409, { error: "resend_limit" }]);
    expect(await get(n._id)).toMatchObject({ resends: 3 });
  });

  it("answers not_found, not a 500, for a copy whose original the TTL removed", async () => {
    const { n } = await dead();
    const { cookie } = await seedStaff("operations");
    const copy = await (await resend(n._id, { confirmUnknownSms: false }, cookie)).json();
    await (
      await col()
    ).updateOne(
      { _id: new ObjectId(copy.newId) },
      { $set: { status: "dead", lastError: "permanent" } },
    );
    await (await col()).deleteOne({ _id: n._id });
    const res = await resend(copy.newId, { confirmUnknownSms: false }, cookie);
    expect([res.status, await res.json()]).toEqual([404, { error: "not_found" }]);
    expect(await audits()).toHaveLength(1);
    expect((await get(new ObjectId(copy.newId))).resentAs).toBeUndefined();
  });

  it("lets only one of two parallel resends win", async () => {
    const { n } = await dead();
    const { cookie } = await seedStaff("operations");
    const results = await Promise.all(
      [1, 2].map(async () => (await resend(n._id, { confirmUnknownSms: false }, cookie)).status),
    );
    expect(results.sort()).toEqual([200, 409]);
    expect(await (await col()).countDocuments({ dedupeKey: `${n.dedupeKey}:r1` })).toBe(1);
    expect(await audits()).toHaveLength(1);
  });

  it("is operations and admin only: a pharmacist gets 403, no session 401, no Origin 403, a bad body 400", async () => {
    const { n } = await dead();
    const pharm = await seedStaff("pharmacist");
    expect((await resend(n._id, { confirmUnknownSms: false }, pharm.cookie)).status).toBe(403);
    expect((await resend(n._id, { confirmUnknownSms: false })).status).toBe(401);
    const ops = await seedStaff("operations");
    expect((await resend(n._id, { confirmUnknownSms: false }, ops.cookie, null)).status).toBe(403);
    expect((await resend(n._id, {}, ops.cookie)).status).toBe(400);
    expect((await resend(n._id, { confirmUnknownSms: "yes" }, ops.cookie)).status).toBe(400);
    expect((await get(n._id)).resentAs).toBeUndefined();
    const admin = await seedStaff("admin");
    expect((await resend(n._id, { confirmUnknownSms: false }, admin.cookie)).status).toBe(200);
  });
});

describe("GET /api/admin/notifications and the per-order view", () => {
  it("lists dead rows newest first with the order number, masked destination and no vars, link or contact", async () => {
    const { cookie } = await seedStaff("operations");
    const { n: a, order } = await dead({ toMasked: maskPhone(PHONE) });
    const { n: b } = await dead({ channel: "sms", lastError: "outcome_unknown" });
    await dead({ status: "sent" });
    const res = await list("?status=dead", cookie);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(PHONE);
    expect(text).not.toContain(EMAIL);
    expect(text).not.toContain("x.test");
    expect(text).not.toContain("vars");
    const body = JSON.parse(text);
    expect(body.rows.map((r: { id: string }) => r.id)).toEqual([
      b._id.toHexString(),
      a._id.toHexString(),
    ]);
    expect(body.rows[1]).toEqual({
      id: a._id.toHexString(),
      orderNumber: order.number,
      type: "order_placed",
      channel: "email",
      status: "dead",
      attempts: 3,
      lastError: "permanent",
      toMasked: maskPhone(PHONE),
      createdAt: clock.now().toISOString(),
      sentAt: null,
      resentAs: null,
      canResend: true,
      confirmRequired: false,
    });
    expect(body.rows[0]).toMatchObject({ canResend: true, confirmRequired: true });
    expect(body.next).toBeNull();
  });

  it("pages by cursor, hides a resent row's resend button, and counts dead rows", async () => {
    const { cookie } = await seedStaff("operations");
    const rows = [await dead(), await dead(), await dead()];
    const page1 = await (await list("?status=dead&limit=2", cookie)).json();
    expect(page1.rows).toHaveLength(2);
    expect(page1.next).toBe(page1.rows[1].id);
    const page2 = await (await list(`?status=dead&limit=2&after=${page1.next}`, cookie)).json();
    expect(page2.rows).toHaveLength(1);
    expect(page2.next).toBeNull();
    expect(await countDeadNotifications()).toBe(3);
    await resend(rows[0]!.n._id, { confirmUnknownSms: false }, cookie);
    const all = await (await list("?status=dead", cookie)).json();
    const resent = all.rows.find((r: { id: string }) => r.id === rows[0]!.n._id.toHexString());
    expect(resent).toMatchObject({ canResend: false, resentAs: expect.any(String) });
  });

  it("lets a pharmacist read it (orders.read) and refuses a bad status, an anonymous caller", async () => {
    const pharm = await seedStaff("pharmacist");
    expect((await list("?status=dead", pharm.cookie)).status).toBe(200);
    expect((await list("?status=sent", pharm.cookie)).status).toBe(400);
    expect((await list("", pharm.cookie)).status).toBe(400);
    expect((await list("?status=dead")).status).toBe(401);
  });

  it("shows an order's notifications of every status, and 404s an unknown order", async () => {
    const { cookie } = await seedStaff("operations");
    const { n, order } = await dead();
    const ok = await seedNotification(clock.now(), {
      orderId: order._id,
      channel: "sms",
      status: "sent",
      toMasked: maskPhone(PHONE),
      sentAt: clock.now(),
    });
    const get1 = (number: string) =>
      FOR_ORDER(getReq(`/api/admin/orders/${number}/notifications`, { cookie }), {
        params: Promise.resolve({ number }),
      });
    const res = await get1(order.number);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("vars");
    expect(text).not.toContain("x.test");
    const rows = JSON.parse(text).rows as { id: string; status: string }[];
    expect(rows.map((r) => r.id).sort()).toEqual([n._id, ok._id].map(String).sort());
    expect(rows.map((r) => r.status).sort()).toEqual(["dead", "sent"]);
    expect((await get1("AAR-2611-99999")).status).toBe(404);
    expect((await get1("nope")).status).toBe(404);
  });
});
