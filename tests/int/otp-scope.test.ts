import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { deliverOtp } from "@/server/auth/deliver";
import { identifierKey } from "@/server/auth/identifier";
import {
  LOGIN_SCOPE,
  OTP_COLLECTION,
  cancelOtpChallenge,
  challengeKey,
  checkOtpChallenge,
  issueOtpChallenge,
  resendCooldownSec,
  verifyOtpChallenge,
  type ChallengeScope,
} from "@/server/auth/otp";
import { getDb } from "@/server/db/client";
import "@/server/db/register-all";
import { readOutbox, resetDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import { OUTBOX_COLLECTION } from "@/server/providers/outbox";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";

beforeAll(async () => {
  vi.stubEnv("OTP_PEPPER", "x".repeat(64));
  resetEnvForTests();
  await startMemoryReplSet();
}, 120_000);
afterAll(async () => {
  resetDepsForTests();
  await stopMemoryReplSet();
  vi.unstubAllEnvs();
  resetEnvForTests();
});
beforeEach(async () => {
  resetDepsForTests();
  await clearCollections(OTP_COLLECTION, OUTBOX_COLLECTION);
});

const X = { channel: "phone", value: "+919876543210" } as const;
const T = new Date("2026-11-17T04:30:00Z");
const userA = new ObjectId("6560a1b2c3d4e5f6a7b8c9d0");
const userB = new ObjectId("6560a1b2c3d4e5f6a7b8c9d1");
const linkA: ChallengeScope = { kind: "link", userId: userA };
const linkB: ChallengeScope = { kind: "link", userId: userB };

async function issue(scope: ChallengeScope, now = T) {
  const r = await issueOtpChallenge(X, now, scope);
  if (!r.ok) throw new Error("issue failed");
  return r;
}

describe("challengeKey", () => {
  it("keeps the login key and prefixes a link key with the user id", () => {
    expect(challengeKey(X, LOGIN_SCOPE)).toBe(identifierKey(X));
    expect(challengeKey(X, linkA)).toBe(`link:${userA.toHexString()}:${identifierKey(X)}`);
  });
});

describe("scoped challenges", () => {
  it("stores a link challenge under its own key", async () => {
    await issue(linkA);
    const ids = await (await getDb()).collection(OTP_COLLECTION).distinct("_id");
    expect(ids).toEqual([challengeKey(X, linkA)]);
  });

  it("accepts a link code only in the same user's link scope", async () => {
    const { code } = await issue(linkA);
    expect(await verifyOtpChallenge(X, code, T, LOGIN_SCOPE)).toEqual({
      ok: false,
      reason: "no_active_challenge",
    });
    expect(await verifyOtpChallenge(X, code, T)).toEqual({
      ok: false,
      reason: "no_active_challenge",
    });
    expect(await checkOtpChallenge(X, code, T)).toEqual({
      ok: false,
      reason: "no_active_challenge",
    });
    expect(await verifyOtpChallenge(X, code, T, linkB)).toEqual({
      ok: false,
      reason: "no_active_challenge",
    });
    expect(await verifyOtpChallenge(X, code, T, linkA)).toEqual({ ok: true });
  });

  it("does not accept a login code in a link scope", async () => {
    const { code } = await issue(LOGIN_SCOPE);
    expect(await verifyOtpChallenge(X, code, T, linkA)).toEqual({
      ok: false,
      reason: "no_active_challenge",
    });
    expect(await checkOtpChallenge(X, code, T, linkA)).toEqual({
      ok: false,
      reason: "no_active_challenge",
    });
    expect(await verifyOtpChallenge(X, code, T)).toEqual({ ok: true });
  });

  it("keeps the login and link cooldowns apart", async () => {
    await issue(linkA);
    expect(await resendCooldownSec(X, T)).toBe(0);
    expect(await resendCooldownSec(X, T, LOGIN_SCOPE)).toBe(0);
    expect(await resendCooldownSec(X, T, linkA)).toBe(30);
    expect(await resendCooldownSec(X, T, linkB)).toBe(0);

    await clearCollections(OTP_COLLECTION);
    await issue(LOGIN_SCOPE);
    expect(await resendCooldownSec(X, T, linkA)).toBe(0);
    expect(await resendCooldownSec(X, T)).toBe(30);
  });

  it("cancels only the named scope's challenge", async () => {
    const login = await issue(LOGIN_SCOPE);
    const link = await issue(linkA);
    await cancelOtpChallenge(X, login.challengeId, linkA);
    await cancelOtpChallenge(X, link.challengeId);
    expect(await resendCooldownSec(X, T)).toBe(30);
    expect(await resendCooldownSec(X, T, linkA)).toBe(30);
    await cancelOtpChallenge(X, link.challengeId, linkA);
    expect(await resendCooldownSec(X, T, linkA)).toBe(0);
    expect(await resendCooldownSec(X, T)).toBe(30);
  });
});

describe("deliverOtp", () => {
  const MAIL = { channel: "email", value: "a@example.com" } as const;
  const payload = async () => {
    const [m] = await readOutbox(MAIL.value);
    return m!.payload as { subject: string; text: string; html: string };
  };

  it("sends the link email copy", async () => {
    await deliverOtp(MAIL, "482913", "link");
    const p = await payload();
    expect(p.subject).toBe("Your Aarvion verification code");
    expect(p.text).toBe(
      "482913 is your Aarvion verification code. It expires in 5 minutes. Aarvion staff will never ask you for this code.",
    );
    expect(p.html).toBe(
      "<p><strong>482913</strong> is your Aarvion verification code. It expires in 5 minutes. Aarvion staff will never ask you for this code.</p>",
    );
  });

  it("keeps the login email copy", async () => {
    await deliverOtp(MAIL, "482913", "login");
    const p = await payload();
    expect(p.subject).toBe("Your Aarvion login code");
    expect(p.text).toBe(
      "482913 is your Aarvion login code. It expires in 5 minutes. Aarvion staff will never ask you for this code.",
    );
    expect(p.html).toBe(
      "<p><strong>482913</strong> is your Aarvion login code. It expires in 5 minutes. Aarvion staff will never ask you for this code.</p>",
    );
  });

  it.each(["login", "link"] as const)(
    "sends the DLT otp template by SMS for %s",
    async (purpose) => {
      await deliverOtp(X, "482913", purpose);
      const [m] = await readOutbox(X.value);
      expect(m!.payload).toMatchObject({
        templateId: "otp",
        vars: { code: "482913", minutes: "5" },
      });
    },
  );
});
