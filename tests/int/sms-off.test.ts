import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as resendRoute } from "@/app/api/admin/notifications/[id]/resend/route";
import { POST as linkSend } from "@/app/api/account/channels/send/route";
import { POST as linkVerify } from "@/app/api/account/channels/verify/route";
import { POST as loginSend } from "@/app/api/auth/otp/send/route";
import { POST as loginVerify } from "@/app/api/auth/otp/verify/route";
import { grantStaff } from "@/server/admin/staff";
import { SESSION_COOKIE } from "@/server/auth/cookie";
import { OTP_COLLECTION } from "@/server/auth/otp";
import { SESSIONS_COLLECTION, createSession } from "@/server/auth/sessions";
import { USERS_COLLECTION, findOrCreateUserByIdentifier, type UserDoc } from "@/server/auth/users";
import { marketingChannelsOf } from "@/server/account/marketing";
import { setMarketingConsent } from "@/server/account/profile";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import { NOTIFICATIONS_COLLECTION, type NotificationDoc } from "@/server/notifications/outbox";
import { sendDueNotifications } from "@/server/notifications/send";
import { placeOrder } from "@/server/orders/place";
import { applyTransition, ORDERS_COLLECTION, type OrderDoc } from "@/server/orders/orders";
import { toOrderView } from "@/server/orders/view";
import { OUTBOX_COLLECTION } from "@/server/providers/outbox";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { jsonPost } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedNotification } from "../helpers/notify";
import { addVerifiedEmail, placeInput, seedShopper } from "../helpers/orders";
import { lastOtpCode } from "../helpers/otp";
import { runPnpm } from "../helpers/run-script";
import { seedStaff } from "../helpers/staff";

/**
 * `SMS_PROVIDER=none`, the email-only launch: a phone code is refused with one answer that says
 * nothing of accounts and writes nothing, email works as ever, and orders queue no SMS. The same
 * routes with SMS on are covered by their own files.
 */
const KNOWN = "+919876543210";
const UNKNOWN = "+919812345678";
const EMAIL = "asha@example.com";
const OFF = { error: "phone_codes_off" };
let clock: ReturnType<typeof installClock>;

function setSms(value: "none" | "mock") {
  vi.stubEnv("SMS_PROVIDER", value);
  resetEnvForTests();
  resetDepsForTests();
  clock = installClock("2026-12-20T06:00:00Z");
}
const count = async (name: string) => (await getDb()).collection(name).countDocuments();
/** Everything a code request could write: challenges, limits, messages, users, sessions, audit. */
const written = async () =>
  Promise.all(
    [OTP_COLLECTION, RATE_LIMITS_COLLECTION, OUTBOX_COLLECTION]
      .concat([USERS_COLLECTION, SESSIONS_COLLECTION, "audit_logs"])
      .map(count),
  );
const queued = async () =>
  (await getDb()).collection<NotificationDoc>(NOTIFICATIONS_COLLECTION).find().toArray();

beforeAll(async () => {
  vi.stubEnv("OTP_PEPPER", "x".repeat(64));
  vi.stubEnv("APP_URL", "https://x.test");
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  resetDepsForTests();
  await stopMemoryReplSet();
  vi.unstubAllEnvs();
  resetEnvForTests();
});
beforeEach(async () => {
  for (const m of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, m).mockImplementation(() => {});
  }
  setSms("none");
  await clearCollections(
    ...[OTP_COLLECTION, RATE_LIMITS_COLLECTION, OUTBOX_COLLECTION, USERS_COLLECTION],
    ...[SESSIONS_COLLECTION, NOTIFICATIONS_COLLECTION, ORDERS_COLLECTION, "audit_logs"],
  );
});
afterEach(() => vi.restoreAllMocks());

describe("phone codes", () => {
  it("login send and verify answer 403 phone_codes_off alike for any number, writing nothing", async () => {
    await findOrCreateUserByIdentifier({ channel: "phone", value: KNOWN }, clock.now());
    const before = await written();
    const signup = { name: "Asha Rao", adult: true, termsPrivacy: true, marketing: false };
    for (const identifier of [KNOWN, UNKNOWN, "not a number"]) {
      const body = { channel: "phone", identifier };
      const answers = [
        await loginSend(jsonPost("/api/auth/otp/send", body)),
        await loginVerify(jsonPost("/api/auth/otp/verify", { ...body, code: "123456" })),
        await loginVerify(jsonPost("/api/auth/otp/verify", { ...body, code: "123456", signup })),
      ];
      for (const res of answers) {
        expect(res.status).toBe(403);
        expect(res.headers.get("retry-after")).toBeNull();
        expect(await res.json()).toEqual(OFF);
      }
    }
    expect(await written()).toEqual(before);
  });

  it("a code sent before SMS was turned off no longer signs in", async () => {
    setSms("mock");
    await loginSend(jsonPost("/api/auth/otp/send", { channel: "phone", identifier: KNOWN }));
    const code = await lastOtpCode(KNOWN);
    setSms("none");
    const res = await loginVerify(
      jsonPost("/api/auth/otp/verify", { channel: "phone", identifier: KNOWN, code }),
    );
    expect(res.status).toBe(403);
    expect(await count(SESSIONS_COLLECTION)).toBe(0);
  });

  it("linking a phone is refused, writing nothing, whoever holds the number", async () => {
    await findOrCreateUserByIdentifier({ channel: "phone", value: KNOWN }, clock.now());
    const { user } = await findOrCreateUserByIdentifier(
      { channel: "email", value: EMAIL },
      clock.now(),
    );
    const { token } = await createSession(user, clock.now());
    const cookie = `${SESSION_COOKIE}=${token}`;
    const before = await written();
    for (const identifier of [KNOWN, UNKNOWN]) {
      const body = { channel: "phone", identifier };
      const sent = await linkSend(jsonPost("/api/account/channels/send", body, { cookie }));
      const checked = await linkVerify(
        jsonPost("/api/account/channels/verify", { ...body, code: "123456" }, { cookie }),
      );
      for (const res of [sent, checked]) {
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual(OFF);
      }
    }
    expect(await written()).toEqual(before);
  });
});

describe("email codes", () => {
  it("sign-up and sign-in work as ever", async () => {
    const email = { channel: "email", identifier: EMAIL };
    expect((await loginSend(jsonPost("/api/auth/otp/send", email))).status).toBe(200);
    const code = await lastOtpCode(EMAIL);
    const signup = { name: "Asha Rao", adult: true, termsPrivacy: true, marketing: false };
    const first = await loginVerify(jsonPost("/api/auth/otp/verify", { ...email, code, signup }));
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ isNewUser: true });
  });

  it("an admin granted by email (`pnpm staff grant`) signs in with a staff session", async () => {
    const STAFF = "owner@example.com";
    const granted = await grantStaff({ identifier: STAFF, role: "admin", now: clock.now() });
    expect(granted).toMatchObject({ ok: true, created: true });
    const email = { channel: "email", identifier: STAFF };
    expect((await loginSend(jsonPost("/api/auth/otp/send", email))).status).toBe(200);
    const res = await loginVerify(
      jsonPost("/api/auth/otp/verify", { ...email, code: await lastOtpCode(STAFF) }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ isNewUser: false });
    expect(res.headers.get("set-cookie")).not.toContain("Max-Age"); // a staff session
  });
});

describe("staff granted by phone", () => {
  it("grantStaff refuses a staff role for a phone, writing nothing, and still lets one be demoted", async () => {
    const before = await written();
    const res = await grantStaff({ identifier: KNOWN, role: "admin", now: clock.now() });
    expect(res).toEqual({ ok: false, error: "phone_sign_in_off" });
    expect(await written()).toEqual(before);
    expect(
      await grantStaff({ identifier: KNOWN, role: "customer", now: clock.now() }),
    ).toMatchObject({
      ok: true,
    });
  });

  it("`pnpm staff grant --id +91…` exits 1 with the code and a hint to grant by email", async () => {
    const res = await runPnpm(
      ["--silent", "staff", "grant", "--id", KNOWN, "--role", "admin", "--name", "Asha Rao"],
      { ...process.env },
    );
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("phone_sign_in_off");
    expect(res.stderr).toContain("grant by email");
    expect(res.stderr).not.toContain(KNOWN);
    expect(await count(USERS_COLLECTION)).toBe(0);
  }, 60_000);
});

describe("news consent", () => {
  const signup = { name: "Asha Rao", adult: true, termsPrivacy: true, marketing: true };
  const stored = async () =>
    (await (await getDb()).collection<UserDoc>(USERS_COLLECTION).findOne({ email: EMAIL }))!;

  it("an opt-in at sign-up or on the privacy page records email alone, so no SMS news ever follows", async () => {
    const email = { channel: "email", identifier: EMAIL };
    await loginSend(jsonPost("/api/auth/otp/send", email));
    const code = await lastOtpCode(EMAIL);
    expect(
      (await loginVerify(jsonPost("/api/auth/otp/verify", { ...email, code, signup }))).status,
    ).toBe(200);
    const user = await stored();
    expect(user.consents!.marketing).toEqual({
      optedIn: true,
      at: clock.now(),
      channels: ["email"],
    });

    await setMarketingConsent(user._id, false, clock.now());
    expect((await stored()).consents!.marketing).toEqual({ optedIn: false, at: clock.now() });
    clock.advance(60_000);
    await setMarketingConsent(user._id, true, clock.now());
    const consent = (await stored()).consents!.marketing;
    expect(consent.channels).toEqual(["email"]);
    const [row] = await (
      await getDb()
    )
      .collection("audit_logs")
      .find({ action: "account.marketing" })
      .sort({ at: -1 })
      .toArray();
    expect(row!.meta).toEqual({ optedIn: true, channels: "email" });

    setSms("mock"); // SMS turned on later: the stored choice still names email alone
    expect(marketingChannelsOf(consent)).toEqual(["email"]);
  });
});

describe("order messages", () => {
  async function order(s: Awaited<ReturnType<typeof seedShopper>>): Promise<OrderDoc> {
    const placed = await placeOrder({ user: s.user, input: await placeInput(s), now: clock.now() });
    if (!placed.ok) throw new Error("not placed");
    return placed.order;
  }

  it("queues email only, and the order page promises email only, though a phone is verified", async () => {
    const s = await seedShopper();
    await addVerifiedEmail(s.user._id, EMAIL);
    const placed = await order(s);
    expect((await queued()).map((m) => m.channel)).toEqual(["email"]);
    const user = (await (await getDb()).collection(USERS_COLLECTION).findOne({
      _id: s.user._id,
    })) as unknown as typeof s.user;
    expect(toOrderView(placed, null, clock.now(), false, user).notify).toEqual({
      sms: false,
      email: true,
    });
  });

  it("a phone-only account still places and moves an order, with no message", async () => {
    const s = await seedShopper();
    const placed = await order(s);
    const moved = await applyTransition({
      order: placed,
      event: { type: "confirm" },
      by: "staff",
      actor: { type: "system" },
      now: clock.now(),
    });
    expect(moved.ok).toBe(true);
    expect(await queued()).toEqual([]);
  });

  it("skips an SMS queued before the switch, and staff cannot resend a failed one", async () => {
    const { user } = await findOrCreateUserByIdentifier(
      { channel: "phone", value: KNOWN },
      clock.now(),
    );
    await seedNotification(clock.now(), { userId: user._id });
    expect(await sendDueNotifications({ now: clock.now() })).toMatchObject({ skipped: 1, sent: 0 });
    expect((await queued())[0]).toMatchObject({ status: "skipped" });
    expect(await count(RATE_LIMITS_COLLECTION)).toBe(0);

    const dead = await seedNotification(clock.now(), { status: "dead", lastError: "permanent" });
    const { cookie } = await seedStaff("admin");
    const id = dead._id.toHexString();
    const res = await resendRoute(
      jsonPost(`/api/admin/notifications/${id}/resend`, { confirmUnknownSms: false }, { cookie }),
      { params: Promise.resolve({ id }) },
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "sms_off" });
    expect(await queued()).toHaveLength(2);
  });
});
