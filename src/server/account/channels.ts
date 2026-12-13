import { z } from "zod";
import { appendAudit } from "../audit.ts";
import type { AuthContext } from "../auth/guards.ts";
import { deliverOtp } from "../auth/deliver.ts";
import {
  normalizeIdentifier,
  identifierKey,
  type Channel,
  type Identifier,
} from "../auth/identifier.ts";
import {
  OTP_SEND_LIMITS,
  OTP_VERIFY_IP_LIMIT,
  RESEND_AFTER_SEC,
  SendOtpBody,
} from "../auth/login.ts";
import {
  cancelOtpChallenge,
  issueOtpChallenge,
  resendCooldownSec,
  verifyOtpChallenge,
  type ChallengeScope,
} from "../auth/otp.ts";
import { revokeOtherSessions } from "../auth/sessions.ts";
import { setVerifiedIdentifier, type UserDoc } from "../auth/users.ts";
import { withTransaction } from "../db/transaction.ts";
import { HttpError } from "../http.ts";
import { log } from "../log.ts";
import { hitRateLimit, peekRateLimit } from "../security/rate-limit.ts";
import { getProfile, type ProfileView } from "./profile.ts";

// A phone and an email are personal data (DPDP): never logged, audited or put in an error. The
// audit row and the logs here carry the channel name only.

export const LINK_LIMITS = {
  sendPerUser: { limit: 5, windowMs: 3_600_000 },
  failPerUser: { limit: 10, windowMs: 86_400_000 },
} as const;

/** `POST /api/account/channels/verify`: the send body plus the code, loose so every bad code is `invalid_code`. */
export const VerifyChannelBody = SendOtpBody.extend({ code: z.string().max(16) });

const linkScope = (user: Pick<UserDoc, "_id">): ChallengeScope => ({
  kind: "link",
  userId: user._id,
});

/** The value and verification time a user holds for a channel; null unless both are stored. */
function verifiedValue(user: UserDoc, channel: Channel): string | null {
  const [value, at] =
    channel === "phone" ? [user.phone, user.phoneVerifiedAt] : [user.email, user.emailVerifiedAt];
  return value !== undefined && at !== undefined ? value : null;
}

/**
 * Staff identifiers change only through `pnpm staff` (ruling R3): a stolen staff session could
 * otherwise move an admin's sign-in to the thief. Routes call this before any limit or send.
 */
export function refuseStaff(auth: AuthContext): void {
  if (auth.user.role !== "customer") throw new HttpError(403, "staff_account");
}

export type SendChannelResult =
  | { ok: true; resendAfterSec: 30 }
  | { ok: false; error: "invalid_identifier" | "unchanged" | "delivery_failed" }
  | { ok: false; error: "resend_cooldown" | "rate_limited"; retryAfterSec: number };

/**
 * Sends a code to a phone or email the user wants to link. The order is fixed: normalise;
 * `unchanged` when it is the user's own verified value (nothing is sent); the link resend
 * cooldown (spends no budget); `otp-send:ip`; `account:link-send:user`; `otp-send:id` (shared
 * with login, so the budget of an identifier is one); issue (link scope); deliver. Nothing reads
 * another user, so a number held by another account answers exactly like a free one; that
 * account is only revealed after a correct code (`verifyChannelCode`).
 */
export async function sendChannelCode(i: {
  user: UserDoc;
  channel: Channel;
  identifier: string;
  ipBucket: string;
  now: Date;
}): Promise<SendChannelResult> {
  const id = normalizeIdentifier(i.channel, i.identifier);
  if (!id) return { ok: false, error: "invalid_identifier" };
  if (verifiedValue(i.user, i.channel) === id.value) return { ok: false, error: "unchanged" };

  const scope = linkScope(i.user);
  const wait = await resendCooldownSec(id, i.now, scope);
  if (wait > 0) return { ok: false, error: "resend_cooldown", retryAfterSec: wait };

  const limits = [
    { key: `otp-send:ip:${i.ipBucket}`, ...OTP_SEND_LIMITS.perIp },
    { key: `account:link-send:user:${i.user._id.toHexString()}`, ...LINK_LIMITS.sendPerUser },
    { key: `otp-send:id:${identifierKey(id)}`, ...OTP_SEND_LIMITS.perIdentifier },
  ];
  for (const l of limits) {
    const hit = await hitRateLimit({ ...l, now: i.now });
    if (!hit.allowed) return { ok: false, error: "rate_limited", retryAfterSec: hit.retryAfterSec };
  }

  const issued = await issueOtpChallenge(id, i.now, scope);
  if (!issued.ok) {
    return { ok: false, error: "resend_cooldown", retryAfterSec: issued.retryAfterSec };
  }
  // A provider misconfiguration throws here, outside the try, and stays a 500; only a failed send
  // (the promise rejecting) is delivery_failed (as in login's `sendOtp`).
  const delivery = deliverOtp(id, issued.code, "link");
  try {
    await delivery;
  } catch (err) {
    log.error("link otp delivery failed", err);
    await cancelOtpChallenge(id, issued.challengeId, scope);
    return { ok: false, error: "delivery_failed" };
  }
  return { ok: true, resendAfterSec: RESEND_AFTER_SEC };
}

export type VerifyChannelResult =
  | { ok: true; change: "added" | "changed"; profile: ProfileView }
  | { ok: false; error: "invalid_code" | "identifier_taken" }
  | { ok: false; error: "too_many_attempts" | "rate_limited"; retryAfterSec: number };

/** Thrown out of the transaction on a unique-index clash: the server has already aborted it. */
class IdentifierTaken extends Error {}

/**
 * Checks the code and moves the channel to the user. The order is fixed: normalise;
 * `otp-verify:ip`; peek `account:link-fail:user` (a mismatch hits it, a miss without a live
 * challenge does not); `verifyOtpChallenge` (link scope; every failure is `invalid_code`); then
 * one transaction holding the write (`setVerifiedIdentifier`: value and verified date together),
 * `revokeOtherSessions` (ruling R5: it cannot be lost to a crash after the change) and the audit
 * row. Another account holding the identifier is `identifier_taken`, answered only after a
 * correct code, with nothing written. Add or change follows the verified state before the write
 * (ruling R12): no value or no verified date is an add.
 */
export async function verifyChannelCode(i: {
  auth: AuthContext;
  channel: Channel;
  identifier: string;
  code: string;
  ipBucket: string;
  now: Date;
}): Promise<VerifyChannelResult> {
  const id = normalizeIdentifier(i.channel, i.identifier);
  if (!id) return { ok: false, error: "invalid_code" };
  const { user, session } = i.auth;

  const ip = await hitRateLimit({
    key: `otp-verify:ip:${i.ipBucket}`,
    ...OTP_VERIFY_IP_LIMIT,
    now: i.now,
  });
  if (!ip.allowed) return { ok: false, error: "rate_limited", retryAfterSec: ip.retryAfterSec };

  const failKey = `account:link-fail:user:${user._id.toHexString()}`;
  const cap = await peekRateLimit({ key: failKey, ...LINK_LIMITS.failPerUser, now: i.now });
  if (!cap.allowed) {
    return { ok: false, error: "too_many_attempts", retryAfterSec: cap.retryAfterSec };
  }

  const checked = await verifyOtpChallenge(id, i.code, i.now, linkScope(user));
  if (!checked.ok) {
    if (checked.reason === "mismatch") {
      await hitRateLimit({ key: failKey, ...LINK_LIMITS.failPerUser, now: i.now });
    }
    return { ok: false, error: "invalid_code" };
  }

  let change: "added" | "changed";
  try {
    change = await withTransaction(async (tx) => {
      const set = await setVerifiedIdentifier(user._id, id, i.now, tx);
      if ("error" in set) throw new IdentifierTaken();
      const wasVerified = verifiedValue(set.before, id.channel) !== null;
      await revokeOtherSessions(user._id, session._id, tx);
      const result = wasVerified ? "changed" : "added";
      await appendAudit(
        {
          at: i.now,
          action: wasVerified ? "account.channel_change" : "account.channel_add",
          actor: { type: "user", userId: user._id, role: user.role },
          target: { type: "user", id: user._id.toHexString() },
          meta: { channel: id.channel },
        },
        { session: tx },
      );
      return result;
    });
  } catch (err) {
    if (err instanceof IdentifierTaken) return { ok: false, error: "identifier_taken" };
    throw err;
  }

  const profile = await getProfile(user._id);
  if (!profile) throw new Error("verifyChannelCode: user vanished after the change");
  return { ok: true, change, profile };
}

export type { Identifier };
