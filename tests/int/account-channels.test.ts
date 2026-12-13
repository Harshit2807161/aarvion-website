import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as sendRoute } from "@/app/api/account/channels/send/route";
import { POST as verifyRoute } from "@/app/api/account/channels/verify/route";
import { GET as meRoute } from "@/app/api/auth/me/route";
import { POST as loginSend } from "@/app/api/auth/otp/send/route";
import { POST as loginVerify } from "@/app/api/auth/otp/verify/route";
import { SESSION_COOKIE } from "@/server/auth/cookie";
import type { Identifier } from "@/server/auth/identifier";
import { OTP_COLLECTION, verifyOtpChallenge } from "@/server/auth/otp";
import { SESSIONS_COLLECTION, createSession } from "@/server/auth/sessions";
import {
  USERS_COLLECTION,
  findOrCreateUserByIdentifier,
  upsertUserByIdentifier,
  type UserDoc,
} from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all";
import { readOutbox, resetDepsForTests, setDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import { OUTBOX_COLLECTION } from "@/server/providers/outbox";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { getReq, jsonPost } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { lastOtpCode } from "../helpers/otp";
import { seedStaff } from "../helpers/staff";

// The code check runs for real unless a test uses its return to change the world between the
// pre-checks and the transaction (the window the in-transaction re-read must close).
vi.mock("@/server/auth/otp", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/auth/otp")>();
  return { ...actual, verifyOtpChallenge: vi.fn(actual.verifyOtpChallenge) };
});

const SEND = "/api/account/channels/send";
const VERIFY = "/api/account/channels/verify";
const OLD_PHONE = "+919800000001";
const NEW_PHONE = "+919800000002";
const OTHER_PHONE = "+919800000003";

let clock: ReturnType<typeof installClock>;
let logs: ReturnType<typeof vi.spyOn>[] = [];
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reads arbitrary response JSON
const json = async (res: Response) => (await res.json()) as Record<string, any>;

const send = (cookie: string | undefined, channel: string, identifier: string, opts = {}) =>
  sendRoute(jsonPost(SEND, { channel, identifier }, { cookie, ...opts }));
const verify = (
  cookie: string | undefined,
  channel: string,
  identifier: string,
  code: string,
  opts = {},
) => verifyRoute(jsonPost(VERIFY, { channel, identifier, code }, { cookie, ...opts }));

async function userRow(id: UserDoc["_id"]) {
  return (await getDb()).collection<UserDoc>(USERS_COLLECTION).findOne({ _id: id });
}
async function auditRows(action?: string) {
  return (await getDb())
    .collection("audit_logs")
    .find(action ? { action } : { action: /^account\.channel_/ })
    .toArray();
}
async function challenge(key: string) {
  return (await getDb()).collection(OTP_COLLECTION).findOne({ _id: key as never });
}
const cookieFor = (token: string) => `${SESSION_COOKIE}=${token}`;

async function userWith(id: Identifier) {
  const { user } = await findOrCreateUserByIdentifier(id, clock.now());
  const { token } = await createSession(user, clock.now());
  return { user, cookie: cookieFor(token) };
}

/** Invariant: a stored channel always has its verified date, and one of the two is set. */
async function expectVerified(id: UserDoc["_id"]) {
  const u = (await userRow(id))!;
  expect(Boolean(u.phoneVerifiedAt) || Boolean(u.emailVerifiedAt)).toBe(true);
  if (u.phone) expect(u.phoneVerifiedAt).toBeInstanceOf(Date);
  if (u.email) expect(u.emailVerifiedAt).toBeInstanceOf(Date);
}

beforeAll(async () => {
  vi.stubEnv("OTP_PEPPER", "x".repeat(64));
  resetEnvForTests();
  await startMemoryReplSet();
  // The unique phone and email indexes are what make a taken identifier a clash.
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  resetDepsForTests();
  await stopMemoryReplSet();
  vi.unstubAllEnvs();
  resetEnvForTests();
});
beforeEach(async () => {
  vi.stubEnv("OTP_PEPPER", "x".repeat(64));
  resetEnvForTests();
  resetDepsForTests();
  clock = installClock("2026-12-01T10:00:00Z");
  logs = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );
  await clearCollections(
    USERS_COLLECTION,
    SESSIONS_COLLECTION,
    RATE_LIMITS_COLLECTION,
    OTP_COLLECTION,
    OUTBOX_COLLECTION,
    "audit_logs",
  );
});

describe("add a channel", () => {
  it("an email-only user adds a phone; an OTP login with it reaches the same user", async () => {
    const a = await userWith({ channel: "email", value: "asha@example.com" });
    const sent = await send(a.cookie, "phone", NEW_PHONE);
    expect(sent.status).toBe(200);
    expect(await json(sent)).toEqual({ ok: true, resendAfterSec: 30 });
    const out = await readOutbox(NEW_PHONE);
    expect(out).toHaveLength(1);
    expect(out[0]!.channel).toBe("sms");
    expect((out[0]!.payload as { templateId: string }).templateId).toBe("otp");

    const res = await verify(a.cookie, "phone", NEW_PHONE, await lastOtpCode(NEW_PHONE));
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.change).toBe("added");
    expect(body.profile.phone.value).toBe(NEW_PHONE);
    expect(body.profile.phone.verifiedAt).toBe(clock.now().toISOString());
    expect(body.profile.email.value).toBe("asha@example.com");

    clock.advance(31_000);
    expect(
      (await loginSend(jsonPost("/api/auth/otp/send", { channel: "phone", identifier: NEW_PHONE })))
        .status,
    ).toBe(200);
    const login = await loginVerify(
      jsonPost("/api/auth/otp/verify", {
        channel: "phone",
        identifier: NEW_PHONE,
        code: await lastOtpCode(NEW_PHONE),
      }),
    );
    expect(login.status).toBe(200);
    expect((await json(login)).user.id).toBe(a.user._id.toHexString());
    await expectVerified(a.user._id);
  });

  it("a phone stored without a verified date can be sent a code, and is then verified (an add)", async () => {
    const { user } = await upsertUserByIdentifier(
      { channel: "phone", value: OLD_PHONE },
      clock.now(),
    );
    const { token } = await createSession(user, clock.now());
    const cookie = cookieFor(token);
    expect((await send(cookie, "phone", OLD_PHONE)).status).toBe(200);
    const res = await verify(cookie, "phone", OLD_PHONE, await lastOtpCode(OLD_PHONE));
    expect(res.status).toBe(200);
    expect((await json(res)).change).toBe("added");
    expect((await userRow(user._id))!.phoneVerifiedAt).toEqual(clock.now());
    expect((await auditRows())[0]!.action).toBe("account.channel_add");
  });

  it("sending to your own verified phone is 409 unchanged and sends nothing", async () => {
    const a = await userWith({ channel: "phone", value: OLD_PHONE });
    const res = await send(a.cookie, "phone", OLD_PHONE);
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: "unchanged" });
    expect(await readOutbox(OLD_PHONE)).toHaveLength(0);
  });
});

describe("change a channel (Review Focus 5)", () => {
  it("ends the other sessions, keeps this one, releases the old phone, audits once", async () => {
    const a = await userWith({ channel: "phone", value: OLD_PHONE });
    const { token: otherToken } = await createSession(a.user, clock.now());
    await send(a.cookie, "phone", NEW_PHONE);
    const res = await verify(a.cookie, "phone", NEW_PHONE, await lastOtpCode(NEW_PHONE));
    expect(res.status).toBe(200);
    expect((await json(res)).change).toBe("changed");

    expect((await meRoute(getReq("/api/auth/me", { cookie: cookieFor(otherToken) }))).status).toBe(
      401,
    );
    expect((await meRoute(getReq("/api/auth/me", { cookie: a.cookie }))).status).toBe(200);
    const u = (await userRow(a.user._id))!;
    expect(u.phone).toBe(NEW_PHONE);
    expect(u.phoneVerifiedAt).toEqual(clock.now());

    // The old phone is free: signing in with it now starts a new account.
    await loginSend(jsonPost("/api/auth/otp/send", { channel: "phone", identifier: OLD_PHONE }));
    const old = await loginVerify(
      jsonPost("/api/auth/otp/verify", {
        channel: "phone",
        identifier: OLD_PHONE,
        code: await lastOtpCode(OLD_PHONE),
      }),
    );
    expect(old.status).toBe(409);
    expect(await json(old)).toEqual({ error: "signup_required" });

    const rows = await auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: "account.channel_change",
      meta: { channel: "phone" },
      actor: { type: "user", userId: a.user._id },
    });
    const everything = JSON.stringify(rows) + JSON.stringify(logs.flatMap((l) => l.mock.calls));
    for (const secret of [OLD_PHONE, NEW_PHONE, OLD_PHONE.slice(3), NEW_PHONE.slice(3)]) {
      expect(everything).not.toContain(secret);
    }
    await expectVerified(a.user._id);
  });

  it("an email add is audited with the channel name only", async () => {
    const a = await userWith({ channel: "phone", value: OLD_PHONE });
    await send(a.cookie, "email", "New.Mail@Example.com");
    const res = await verify(
      a.cookie,
      "email",
      "new.mail@example.com",
      await lastOtpCode("new.mail@example.com"),
    );
    expect(res.status).toBe(200);
    const rows = await auditRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: "account.channel_add", meta: { channel: "email" } });
    expect(JSON.stringify(rows)).not.toContain("example.com");
    expect(JSON.stringify(logs.flatMap((l) => l.mock.calls))).not.toContain("example.com");
  });
});

describe("an identifier of another account (Review Focus 1)", () => {
  it("looks the same whether the number is taken or free, then 409s after a correct code", async () => {
    const b = await userWith({ channel: "phone", value: OTHER_PHONE });
    const a = await userWith({ channel: "email", value: "a@example.com" });
    const beforeA = await userRow(a.user._id);
    const beforeB = await userRow(b.user._id);
    const { token: otherToken } = await createSession(a.user, clock.now());

    const taken = await send(a.cookie, "phone", OTHER_PHONE);
    const free = await send(a.cookie, "phone", NEW_PHONE);
    expect(taken.status).toBe(free.status);
    expect(await taken.text()).toBe(await free.text());
    expect(await readOutbox(OTHER_PHONE)).toHaveLength(1);
    expect(await readOutbox(NEW_PHONE)).toHaveLength(1);

    const res = await verify(a.cookie, "phone", OTHER_PHONE, await lastOtpCode(OTHER_PHONE));
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: "identifier_taken" });
    expect(await userRow(a.user._id)).toEqual(beforeA);
    expect(await userRow(b.user._id)).toEqual(beforeB);
    expect(await auditRows()).toHaveLength(0);
    // The refused change rolled back with its session revoke: A's other session still works.
    expect((await meRoute(getReq("/api/auth/me", { cookie: cookieFor(otherToken) }))).status).toBe(
      200,
    );
    await expectVerified(a.user._id);
    await expectVerified(b.user._id);
  });

  it("two users verifying the same free email at once: one 200, one 409, one owner", async () => {
    const a = await userWith({ channel: "phone", value: OLD_PHONE });
    const c = await userWith({ channel: "phone", value: OTHER_PHONE });
    const E = "race@example.com";
    await send(a.cookie, "email", E);
    const codeA = await lastOtpCode(E);
    clock.advance(0);
    await send(c.cookie, "email", E);
    const codeC = await lastOtpCode(E);

    const [ra, rc] = await Promise.all([
      verify(a.cookie, "email", E, codeA),
      verify(c.cookie, "email", E, codeC),
    ]);
    expect([ra.status, rc.status].sort()).toEqual([200, 409]);
    const owners = await (
      await getDb()
    )
      .collection<UserDoc>(USERS_COLLECTION)
      .find({ email: E })
      .toArray();
    expect(owners).toHaveLength(1);
    expect(await auditRows()).toHaveLength(1);
    await expectVerified(a.user._id);
    await expectVerified(c.user._id);
  });
});

describe("a code for the wrong purpose (Review Focus 2)", () => {
  it("a login code sent to channels/verify is invalid_code and its challenge is untouched", async () => {
    const a = await userWith({ channel: "email", value: "a@example.com" });
    await loginSend(jsonPost("/api/auth/otp/send", { channel: "phone", identifier: NEW_PHONE }));
    const code = await lastOtpCode(NEW_PHONE);
    const res = await verify(a.cookie, "phone", NEW_PHONE, code);
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ error: "invalid_code" });
    expect((await userRow(a.user._id))!.phone).toBeUndefined();
    // The wrong-scope tries spent nothing of the real login challenge.
    expect((await challenge(`phone:${NEW_PHONE}`))!.attempts).toBe(0);
    for (let n = 0; n < 6; n++) await verify(a.cookie, "phone", NEW_PHONE, "000000");
    expect((await challenge(`phone:${NEW_PHONE}`))!.attempts).toBe(0);
  });

  it("a link code sent to /api/auth/otp/verify is invalid_code and logs nobody in", async () => {
    const a = await userWith({ channel: "email", value: "a@example.com" });
    await send(a.cookie, "phone", NEW_PHONE);
    const res = await loginVerify(
      jsonPost("/api/auth/otp/verify", {
        channel: "phone",
        identifier: NEW_PHONE,
        code: await lastOtpCode(NEW_PHONE),
      }),
    );
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ error: "invalid_code" });
    expect(res.headers.get("set-cookie")).toBeNull();
    expect((await challenge(`link:${a.user._id.toHexString()}:phone:${NEW_PHONE}`))!.attempts).toBe(
      0,
    );
    // ...and the real owner of the link code can still use it.
    const ok = await verify(a.cookie, "phone", NEW_PHONE, await lastOtpCode(NEW_PHONE));
    expect(ok.status).toBe(200);
  });

  it("another user's session presenting a user's link code is invalid_code, nothing changes", async () => {
    const a = await userWith({ channel: "email", value: "a@example.com" });
    const c = await userWith({ channel: "email", value: "c@example.com" });
    await send(a.cookie, "phone", NEW_PHONE);
    const res = await verify(c.cookie, "phone", NEW_PHONE, await lastOtpCode(NEW_PHONE));
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ error: "invalid_code" });
    expect((await userRow(c.user._id))!.phone).toBeUndefined();
    expect((await userRow(a.user._id))!.phone).toBeUndefined();
    expect((await challenge(`link:${a.user._id.toHexString()}:phone:${NEW_PHONE}`))!.attempts).toBe(
      0,
    );
  });

  it("a wrong code, a malformed identifier and no challenge all answer invalid_code", async () => {
    const a = await userWith({ channel: "email", value: "a@example.com" });
    await send(a.cookie, "phone", NEW_PHONE);
    expect((await json(await verify(a.cookie, "phone", NEW_PHONE, "000000"))).error).toBe(
      "invalid_code",
    );
    expect((await json(await verify(a.cookie, "phone", "12345", "123456"))).error).toBe(
      "invalid_code",
    );
    expect((await json(await verify(a.cookie, "phone", OTHER_PHONE, "123456"))).error).toBe(
      "invalid_code",
    );
  });
});

describe("limits and guards", () => {
  it("answers 429 resend_cooldown to an immediate second send", async () => {
    const a = await userWith({ channel: "email", value: "a@example.com" });
    await send(a.cookie, "phone", NEW_PHONE);
    const res = await send(a.cookie, "phone", NEW_PHONE);
    expect(res.status).toBe(429);
    expect((await json(res)).error).toBe("resend_cooldown");
    expect(res.headers.get("retry-after")).not.toBeNull();
  });

  it("the 6th send in an hour, to six numbers, is 429 rate_limited", async () => {
    const a = await userWith({ channel: "email", value: "a@example.com" });
    for (let n = 0; n < 5; n++) {
      expect((await send(a.cookie, "phone", `+91980000010${n}`)).status).toBe(200);
    }
    const res = await send(a.cookie, "phone", "+919800000105");
    expect(res.status).toBe(429);
    expect((await json(res)).error).toBe("rate_limited");
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await readOutbox("+919800000105")).toHaveLength(0);
  });

  it("after 10 wrong codes the right one is too_many_attempts", async () => {
    const a = await userWith({ channel: "email", value: "a@example.com" });
    for (let round = 0; round < 2; round++) {
      await send(a.cookie, "phone", NEW_PHONE);
      for (let n = 0; n < 5; n++) {
        expect((await verify(a.cookie, "phone", NEW_PHONE, "000000")).status).toBe(400);
      }
      clock.advance(31_000);
    }
    await send(a.cookie, "phone", NEW_PHONE);
    const res = await verify(a.cookie, "phone", NEW_PHONE, await lastOtpCode(NEW_PHONE));
    expect(res.status).toBe(429);
    expect((await json(res)).error).toBe("too_many_attempts");
    expect((await userRow(a.user._id))!.phone).toBeUndefined();
  });

  it("answers 400 invalid_identifier and 503 delivery_failed (the challenge is released)", async () => {
    const a = await userWith({ channel: "email", value: "a@example.com" });
    const bad = await send(a.cookie, "phone", "12345");
    expect(bad.status).toBe(400);
    expect(await json(bad)).toEqual({ error: "invalid_identifier" });

    setDepsForTests({
      sms: {
        kind: "mock",
        send: async () => {
          throw new Error("provider down");
        },
      },
    });
    const res = await send(a.cookie, "phone", NEW_PHONE);
    expect(res.status).toBe(503);
    expect(await json(res)).toEqual({ error: "delivery_failed" });
    expect(await challenge(`link:${a.user._id.toHexString()}:phone:${NEW_PHONE}`)).toBeNull();
  });

  it("refuses a staff session with 403 staff_account on both routes, before any send", async () => {
    const staff = await seedStaff("admin");
    const before = await userRow(staff.user._id);
    const s = await send(staff.cookie, "phone", NEW_PHONE);
    expect(s.status).toBe(403);
    expect(await json(s)).toEqual({ error: "staff_account" });
    const v = await verify(staff.cookie, "phone", NEW_PHONE, "123456");
    expect(v.status).toBe(403);
    expect(await json(v)).toEqual({ error: "staff_account" });
    expect(await readOutbox(NEW_PHONE)).toHaveLength(0);
    expect(await userRow(staff.user._id)).toEqual(before);
  });

  it("is 403 without an Origin and 401 signed out", async () => {
    const a = await userWith({ channel: "email", value: "a@example.com" });
    expect((await send(a.cookie, "phone", NEW_PHONE, { origin: null })).status).toBe(403);
    expect((await verify(a.cookie, "phone", NEW_PHONE, "123456", { origin: null })).status).toBe(
      403,
    );
    expect((await send(undefined, "phone", NEW_PHONE)).status).toBe(401);
    expect((await verify(undefined, "phone", NEW_PHONE, "123456")).status).toBe(401);
    expect(await readOutbox(NEW_PHONE)).toHaveLength(0);
  });

  it("rejects a malformed body with 400", async () => {
    const a = await userWith({ channel: "email", value: "a@example.com" });
    const res = await send(a.cookie, "fax", "x");
    expect(res.status).toBe(400);
  });
});

describe("step-up for an add or a change (the P4 step-up ruling)", () => {
  it("a change from a session older than 10 minutes is 403 reauth_required and writes nothing", async () => {
    const a = await userWith({ channel: "phone", value: OLD_PHONE });
    const { token: otherToken } = await createSession(a.user, clock.now());
    clock.advance(601_000);
    const before = await userRow(a.user._id);
    const s = await send(a.cookie, "phone", NEW_PHONE);
    expect(s.status).toBe(403);
    expect(await json(s)).toEqual({ error: "reauth_required" });
    expect(await readOutbox(NEW_PHONE)).toHaveLength(0);
    const v = await verify(a.cookie, "phone", NEW_PHONE, "123456");
    expect(v.status).toBe(403);
    expect(await json(v)).toEqual({ error: "reauth_required" });
    expect(await userRow(a.user._id)).toEqual(before);
    expect(await auditRows()).toHaveLength(0);
    expect((await meRoute(getReq("/api/auth/me", { cookie: cookieFor(otherToken) }))).status).toBe(
      200,
    );
  });

  it("a code sent while fresh cannot be used once the session has aged (nothing written)", async () => {
    const a = await userWith({ channel: "phone", value: OLD_PHONE });
    await send(a.cookie, "phone", NEW_PHONE);
    const code = await lastOtpCode(NEW_PHONE);
    clock.advance(601_000);
    expect((await verify(a.cookie, "phone", NEW_PHONE, code)).status).toBe(403);
    expect((await userRow(a.user._id))!.phone).toBe(OLD_PHONE);
  });

  it("a change from a fresh session (a new sign-in) succeeds", async () => {
    const a = await userWith({ channel: "phone", value: OLD_PHONE });
    clock.advance(601_000);
    const { token } = await createSession(a.user, clock.now());
    const cookie = cookieFor(token);
    await send(cookie, "phone", NEW_PHONE);
    const res = await verify(cookie, "phone", NEW_PHONE, await lastOtpCode(NEW_PHONE));
    expect(res.status).toBe(200);
    expect((await json(res)).change).toBe("changed");
  });

  it("an add from an old session is 403 reauth_required too, and nothing is written", async () => {
    const a = await userWith({ channel: "phone", value: OLD_PHONE });
    clock.advance(25 * 86_400_000);
    const e = "late@example.com";
    const s = await send(a.cookie, "email", e);
    expect(s.status).toBe(403);
    expect(await json(s)).toEqual({ error: "reauth_required" });
    expect(await readOutbox(e)).toHaveLength(0);
    const v = await verify(a.cookie, "email", e, "123456");
    expect(v.status).toBe(403);
    expect((await userRow(a.user._id))!.email).toBeUndefined();
    expect(await auditRows()).toHaveLength(0);
  });

  it("a session revoked after the pre-checks cannot commit a change (in-transaction re-read)", async () => {
    const a = await userWith({ channel: "phone", value: OLD_PHONE });
    await send(a.cookie, "phone", NEW_PHONE);
    const code = await lastOtpCode(NEW_PHONE);
    const actual = await vi.importActual<typeof import("@/server/auth/otp")>("@/server/auth/otp");
    vi.mocked(verifyOtpChallenge).mockImplementationOnce(async (...args) => {
      const res = await actual.verifyOtpChallenge(...args);
      // Another request (the owner changing the number, say) ended this session meanwhile.
      await (await getDb()).collection(SESSIONS_COLLECTION).deleteMany({ userId: a.user._id });
      return res;
    });
    const res = await verify(a.cookie, "phone", NEW_PHONE, code);
    expect(res.status).toBe(401);
    expect((await userRow(a.user._id))!.phone).toBe(OLD_PHONE);
    expect(await auditRows()).toHaveLength(0);
  });

  it("a session that ages past the window after the pre-checks cannot commit either", async () => {
    const a = await userWith({ channel: "phone", value: OLD_PHONE });
    await send(a.cookie, "phone", NEW_PHONE);
    const code = await lastOtpCode(NEW_PHONE);
    const actual = await vi.importActual<typeof import("@/server/auth/otp")>("@/server/auth/otp");
    vi.mocked(verifyOtpChallenge).mockImplementationOnce(async (...args) => {
      const res = await actual.verifyOtpChallenge(...args);
      // The stored session is older than the request's copy of it.
      await (
        await getDb()
      )
        .collection(SESSIONS_COLLECTION)
        .updateMany(
          { userId: a.user._id },
          { $set: { createdAt: new Date(clock.now().getTime() - 601_000) } },
        );
      return res;
    });
    const res = await verify(a.cookie, "phone", NEW_PHONE, code);
    expect(res.status).toBe(403);
    expect(await json(res)).toEqual({ error: "reauth_required" });
    expect((await userRow(a.user._id))!.phone).toBe(OLD_PHONE);
    expect(await auditRows()).toHaveLength(0);
  });

  it("a user suspended after the pre-checks cannot commit a change", async () => {
    const a = await userWith({ channel: "phone", value: OLD_PHONE });
    await send(a.cookie, "phone", NEW_PHONE);
    const code = await lastOtpCode(NEW_PHONE);
    const actual = await vi.importActual<typeof import("@/server/auth/otp")>("@/server/auth/otp");
    vi.mocked(verifyOtpChallenge).mockImplementationOnce(async (...args) => {
      const res = await actual.verifyOtpChallenge(...args);
      await (
        await getDb()
      )
        .collection(USERS_COLLECTION)
        .updateOne({ _id: a.user._id }, { $set: { status: "suspended" } });
      return res;
    });
    const res = await verify(a.cookie, "phone", NEW_PHONE, code);
    expect(res.status).toBe(401);
    expect((await userRow(a.user._id))!.phone).toBe(OLD_PHONE);
    expect(await auditRows()).toHaveLength(0);
  });
});
