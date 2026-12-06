import { z } from "zod";
import { POLICY_VERSION } from "../../config/site.ts";
import { appendAudit } from "../audit.ts";
import { getDeps } from "../deps.ts";
import { hitRateLimit, peekRateLimit, resetRateLimit } from "../security/rate-limit.ts";
import { normalizeIdentifier, identifierKey, type Channel } from "./identifier.ts";
import {
  OTP_TTL_MS,
  cancelOtpChallenge,
  checkOtpChallenge,
  issueOtpChallenge,
  resendCooldownSec,
  verifyOtpChallenge,
} from "./otp.ts";
import {
  createSession,
  revokeSession,
  revokeUserSessions,
  sessionKindForRole,
  type SessionKind,
} from "./sessions.ts";
import {
  findOrCreateUserByIdentifier,
  findUserByIdentifier,
  getUserById,
  toPublicUser,
  type PublicUser,
} from "./users.ts";

export const SendOtpBody = z.object({
  channel: z.enum(["phone", "email"]),
  identifier: z.string().min(1).max(254),
});

export const OTP_SEND_LIMITS = {
  perIp: { limit: 20, windowMs: 3_600_000 },
  perIdentifier: { limit: 3, windowMs: 600_000 },
} as const;

export const RESEND_AFTER_SEC = 30;

export type SendOtpResult =
  | { ok: true; resendAfterSec: 30 }
  | { ok: false; error: "invalid_identifier" }
  | { ok: false; error: "resend_cooldown" | "rate_limited"; retryAfterSec: number }
  | { ok: false; error: "delivery_failed" };

const MINUTES = String(OTP_TTL_MS / 60_000);

/**
 * Order is fixed: normalise, resend cooldown (spends no budget), per-IP limit,
 * per-identifier limit, issue, deliver. The result never depends on whether an
 * account exists, and the code is never logged or returned.
 */
export async function sendOtp(i: {
  channel: Channel;
  identifier: string;
  ipBucket: string;
  now: Date;
}): Promise<SendOtpResult> {
  const id = normalizeIdentifier(i.channel, i.identifier);
  if (!id) return { ok: false, error: "invalid_identifier" };

  const wait = await resendCooldownSec(id, i.now);
  if (wait > 0) return { ok: false, error: "resend_cooldown", retryAfterSec: wait };

  const ip = await hitRateLimit({
    key: `otp-send:ip:${i.ipBucket}`,
    ...OTP_SEND_LIMITS.perIp,
    now: i.now,
  });
  if (!ip.allowed) return { ok: false, error: "rate_limited", retryAfterSec: ip.retryAfterSec };

  const per = await hitRateLimit({
    key: `otp-send:id:${identifierKey(id)}`,
    ...OTP_SEND_LIMITS.perIdentifier,
    now: i.now,
  });
  if (!per.allowed) return { ok: false, error: "rate_limited", retryAfterSec: per.retryAfterSec };

  const issued = await issueOtpChallenge(id, i.now);
  if (!issued.ok) {
    return { ok: false, error: "resend_cooldown", retryAfterSec: issued.retryAfterSec };
  }

  const { code } = issued;
  const { sms, email } = getDeps();
  try {
    if (id.channel === "phone") {
      await sms.send({ to: id.value, templateId: "otp", vars: { code, minutes: MINUTES } });
    } else {
      const text = `${code} is your Aarvion login code. It expires in ${MINUTES} minutes. Aarvion staff will never ask you for this code.`;
      await email.send({
        to: id.value,
        subject: "Your Aarvion login code",
        text,
        html: `<p><strong>${code}</strong> is your Aarvion login code. It expires in ${MINUTES} minutes. Aarvion staff will never ask you for this code.</p>`,
      });
    }
  } catch (err) {
    console.error("otp delivery failed", err instanceof Error ? err.name : "unknown");
    await cancelOtpChallenge(id, issued.challengeId);
    return { ok: false, error: "delivery_failed" };
  }
  return { ok: true, resendAfterSec: RESEND_AFTER_SEC };
}

/** The policy version a sign-up accepts; stored with the consent. */
export const CONSENT_VERSION = POLICY_VERSION;

/**
 * What a new account must send with its first verify: a name with at least one letter, the
 * Terms and Privacy acceptance and the 18+ declaration (both must be true), and the marketing
 * choice (optional in the UI, off by default, but always stated here). Unknown keys are refused.
 *
 * After trimming, the name may hold no Unicode control or format character (`\p{C}`) and no
 * default-ignorable one (Hangul fillers, the combining grapheme joiner): zero-width and bidi
 * marks survive `trim()` and can hide, blank or reorder a name in staff views and emails. The
 * one exception is a zero-width non-joiner or joiner (U+200C, U+200D) with a letter or mark on
 * both sides, which Indic spellings need (the Marathi eyelash ra, an explicit virama).
 */
const NO_HIDDEN_CHARS =
  /^(?:[^\p{C}\p{Default_Ignorable_Code_Point}]|(?<=[\p{L}\p{M}])[\u200C\u200D](?=[\p{L}\p{M}]))*$/u;

/**
 * A person's name: the sign-up rule, shared with the prescription records (patient and doctor
 * names). At least one letter, trimmed, 2 to 80 characters, and no hidden character as above.
 */
export const PersonName = z.string().trim().min(2).max(80).regex(/\p{L}/u).regex(NO_HIDDEN_CHARS);

export const SignupInput = z.strictObject({
  name: PersonName,
  adult: z.literal(true),
  termsPrivacy: z.literal(true),
  marketing: z.boolean(),
});
export type SignupInput = z.infer<typeof SignupInput>;

/**
 * F6: `code` is a loose string so every bad code, including a malformed one,
 * takes the same invalid_code path as a wrong one. A bad `signup` is 400 invalid_request.
 */
export const VerifyOtpBody = SendOtpBody.extend({
  code: z.string().max(16),
  signup: SignupInput.optional(),
});

/**
 * Known risk (F11): the cap is keyed by identifier alone, so a third party who
 * knows a phone or email can lock that user out of login for 24 h. Only a code
 * mismatch against a live challenge counts, so each lockout costs the attacker
 * real OTP sends, which the send limits throttle.
 */
export const OTP_VERIFY_FAILURE_LIMIT = { limit: 10, windowMs: 86_400_000 } as const;

/** Every verify request with a well-formed identifier counts, whatever its outcome. */
export const OTP_VERIFY_IP_LIMIT = { limit: 60, windowMs: 3_600_000 } as const;

export type VerifyOtpResult =
  | { ok: true; user: PublicUser; isNewUser: boolean; token: string; kind: SessionKind }
  | { ok: false; error: "invalid_code" }
  | { ok: false; error: "signup_required" }
  | { ok: false; error: "account_suspended" }
  | { ok: false; error: "too_many_attempts" | "rate_limited"; retryAfterSec: number };

/**
 * Order is fixed: normalise, per-IP limit, failure cap (peek), check the
 * code, then (only once it matched) look up the user, find or create the user,
 * revoke any presented session (anti-fixation), create a fresh session, clear
 * the failure counter. A suspended user is refused (account_suspended) once the
 * code is consumed and before the user is found or created: no session, no
 * audit row, no login stamp. Every code-check failure collapses to invalid_code, but only
 * a mismatch counts toward the cap: a verify with no live challenge cannot
 * guess anything. The code and the token are never logged or returned. A new
 * user is created with the name and consents from `signup`; an existing user's
 * are never changed.
 *
 * Nothing reads the users collection before the code matches, so a caller
 * without the code cannot tell, even by timing, whether an account exists.
 * Without `signup` the code is first checked without being consumed (a match
 * refunds its attempt). An unknown identifier then answers signup_required
 * with no user, session or audit row, and the same code logs in once with
 * `signup`; a known one has the code consumed and logs in.
 */
export async function verifyOtpAndLogin(i: {
  channel: Channel;
  identifier: string;
  code: string;
  signup?: SignupInput | undefined;
  ipBucket: string;
  existingToken: string | null;
  now: Date;
}): Promise<VerifyOtpResult> {
  const id = normalizeIdentifier(i.channel, i.identifier);
  if (!id) return { ok: false, error: "invalid_code" };

  const ip = await hitRateLimit({
    key: `otp-verify:ip:${i.ipBucket}`,
    ...OTP_VERIFY_IP_LIMIT,
    now: i.now,
  });
  if (!ip.allowed) return { ok: false, error: "rate_limited", retryAfterSec: ip.retryAfterSec };

  const failureKey = `otp-verify-fail:${identifierKey(id)}`;
  const cap = await peekRateLimit({ key: failureKey, ...OTP_VERIFY_FAILURE_LIMIT, now: i.now });
  if (!cap.allowed)
    return { ok: false, error: "too_many_attempts", retryAfterSec: cap.retryAfterSec };

  const checked = i.signup
    ? await verifyOtpChallenge(id, i.code, i.now)
    : await checkOtpChallenge(id, i.code, i.now);
  if (!checked.ok) {
    if (checked.reason === "mismatch") {
      await hitRateLimit({ key: failureKey, ...OTP_VERIFY_FAILURE_LIMIT, now: i.now });
    }
    return { ok: false, error: "invalid_code" };
  }
  // Only the code's holder gets here, so looking the account up reveals nothing.
  const existing = await findUserByIdentifier(id);
  if (!i.signup) {
    if (!existing) return { ok: false, error: "signup_required" };
    // A known user: now use the code up. It was just proven right, so a failure here is a
    // concurrent login, an expiry or a resend in between, and it does not count as a guess.
    const used = await verifyOtpChallenge(id, i.code, i.now);
    if (!used.ok) return { ok: false, error: "invalid_code" };
  }
  // The code is used up on both paths by now. A suspension that lands after this read is caught
  // by `getAuth` on the session's first use.
  if (existing?.status === "suspended") {
    // Self-heal: a session that missed the suspension's revoke goes too.
    await revokeUserSessions(existing._id);
    return { ok: false, error: "account_suspended" };
  }

  // Written on insert only: an existing user's name and consents are never replaced.
  const signup = i.signup && {
    name: i.signup.name,
    consents: {
      channel: id.channel,
      termsPrivacy: { version: CONSENT_VERSION, at: i.now },
      adult: { at: i.now },
      marketing: { optedIn: i.signup.marketing, at: i.now },
    },
  };
  const { user, created } = await findOrCreateUserByIdentifier(id, i.now, signup);
  if (i.existingToken) await revokeSession(i.existingToken);
  const { token } = await createSession(user, i.now);
  // A suspension that landed after the check above: read the status again now the session
  // exists, so the race leaves no live session (getAuth would refuse it anyway).
  if ((await getUserById(user._id))?.status === "suspended") {
    await revokeUserSessions(user._id);
    return { ok: false, error: "account_suspended" };
  }
  // C6: the user is logged in by now, so a failing counter reset is logged, never a 500.
  try {
    await resetRateLimit(failureKey);
  } catch (err) {
    console.error("rate limit reset failed", err instanceof Error ? err.name : "unknown");
  }
  // F7: the audit trail must not be able to break a login that already succeeded.
  try {
    await appendAudit({
      at: i.now,
      action: "auth.login",
      actor: { type: "user", userId: user._id, role: user.role },
      meta: { channel: id.channel, isNewUser: created },
    });
  } catch (err) {
    console.error("audit write failed", err instanceof Error ? err.name : "unknown");
  }
  return {
    ok: true,
    user: toPublicUser(user),
    isNewUser: created,
    token,
    kind: sessionKindForRole(user.role),
  };
}
