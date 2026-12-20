import { createHash } from "node:crypto";
import type { ObjectId } from "mongodb";
import { appendAudit } from "../audit.ts";
import { getDeps } from "../deps.ts";
import { requireEnv } from "../env.ts";
import { log } from "../log.ts";
import { assertSendable } from "../notifications/sendable.ts";
import { GOOGLE_ISSUER } from "../providers/google-identity.ts";
import type { GoogleIdentity, GoogleProvider } from "../providers/types.ts";
import { hitRateLimit } from "../security/rate-limit.ts";
import { GOOGLE_FLOW_MS, newGoogleFlow, openGoogleFlow, sameState } from "./google-flow.ts";
import { savePending, takePending, peekPending, type GooglePending } from "./google-pending.ts";
import { normalizeEmail } from "./identifier.ts";
import {
  OTP_VERIFY_IP_LIMIT,
  PersonName,
  openLoginSession,
  signupConsents,
  type SignupInput,
} from "./login.ts";
import { revokeUserSessions, type SessionKind } from "./sessions.ts";
import {
  findOrCreateUserByIdentifier,
  findUserByGoogleSub,
  findUserByIdentifier,
  linkGoogleSub,
  recordGoogleLogin,
  toPublicUser,
  type PublicUser,
  type UserDoc,
} from "./users.ts";

/** Why a Google sign-in stopped; the sign-in page turns each into one plain sentence. */
export type GoogleRefusal =
  | "cancelled"
  | "expired"
  | "failed"
  | "wait"
  | "staff"
  | "suspended"
  | "other_account"
  | "unverified";

type SignedIn = { user: PublicUser; isNewUser: boolean; token: string; kind: SessionKind };

function provider(): GoogleProvider {
  const { google } = getDeps();
  if (!google) throw new Error("google sign-in is not configured");
  return google;
}

/** From `APP_URL`, never the request's host: Google sends the code only to a registered address. */
const redirectUri = () => new URL("/api/auth/google/callback", requireEnv("APP_URL")).href;

export function startGoogle(next: string | null, now: Date): { url: string; sealed: string } {
  const { flow, codeChallenge, sealed } = newGoogleFlow(next, now);
  const { state, nonce } = flow;
  return {
    url: provider().authorizationUrl({ state, nonce, codeChallenge, redirectUri: redirectUri() }),
    sealed,
  };
}

/**
 * The account-takeover rule: whether Google's word alone proves this address. Only when the email
 * is verified AND Google runs the mailbox: a Gmail address, or a Workspace one whose `hd` is the
 * address's own domain. Anyone can open a Google account on somebody's Outlook address, and an
 * address can change hands after Google checked it, so every other one needs our own email code.
 */
export function googleProvesEmail(
  email: string,
  id: Pick<GoogleIdentity, "emailVerified" | "hostedDomain">,
): boolean {
  if (!id.emailVerified) return false;
  const domain = email.slice(email.lastIndexOf("@") + 1);
  if (domain === "gmail.com" || domain === "googlemail.com") return true;
  return id.hostedDomain !== null && id.hostedDomain.toLowerCase() === domain;
}

/** `linkGoogleSub` with its audit row, which a failed write must not turn into a failed sign-in. */
async function link(userId: ObjectId, p: GooglePending, now: Date): Promise<UserDoc | null> {
  const user = await linkGoogleSub(userId, p.email, p.sub, now);
  if (!user) return null;
  try {
    await appendAudit({
      at: now,
      action: "account.channel_add",
      actor: { type: "user", userId, role: user.role },
      target: { type: "user", id: userId.toHexString() },
      meta: { channel: "google" },
    });
  } catch (err) {
    log.error("audit write failed", err);
  }
  await tellLinked(user);
  return user;
}

const LINKED_SUBJECT = "Google sign-in was connected to your Aarvion account";
const LINKED_TEXT = [
  "Google sign-in was connected to your Aarvion account, so that Google account can now sign you in.",
  "If this was not you: sign in with a code sent to this email, open Account, choose Disconnect next to Google, then contact our customer care.",
];

/**
 * Tells the account's verified email that a Google account was tied, the only alarm a person gets
 * if someone else tied theirs (a phished email code). No personal data. Best effort: it never
 * fails the sign-in, and it goes only through a provider allowed here (`assertSendable`).
 */
async function tellLinked(user: UserDoc): Promise<void> {
  if (!user.email || !user.emailVerifiedAt) return;
  try {
    const deps = getDeps();
    assertSendable(deps, "email");
    await deps.email.send({
      to: user.email,
      subject: LINKED_SUBJECT,
      text: LINKED_TEXT.join("\n\n"),
      html: LINKED_TEXT.map((p) => `<p>${p}</p>`).join(""),
    });
  } catch (err) {
    log.error("google link notice failed", err);
  }
}

/** Google never opens a suspended account or a staff one (staff use the email code). */
async function refusalFor(user: UserDoc): Promise<"suspended" | "staff" | null> {
  if (user.status === "suspended") {
    await revokeUserSessions(user._id); // as an email code does: a session that missed the revoke
    return "suspended";
  }
  return user.role === "customer" ? null : "staff";
}

type Resolved = { user: UserDoc } | { refused: GoogleRefusal } | { none: true };

/**
 * The account this Google account opens. Its `sub` decides first. Only a `trusted` address is then
 * looked up, and an account found by it is tied to this `sub` in one conditional write that no
 * other `sub`, role or status can pass. An untrusted address is `none` before anything reads the
 * accounts, so the answer cannot tell whether one exists.
 */
async function resolveAccount(p: GooglePending, now: Date): Promise<Resolved> {
  // More than once, because a read or the write can lose a race to the same person's other tab.
  for (let attempt = 0; attempt < 3; attempt++) {
    const tied = await findUserByGoogleSub(p.sub);
    if (tied) {
      const refused = await refusalFor(tied);
      if (refused) return { refused };
      const user = await recordGoogleLogin(tied._id, p.sub, now);
      if (user) return { user };
      continue;
    }
    if (!p.trusted) return { none: true };
    const holder = await findUserByIdentifier({ channel: "email", value: p.email });
    if (!holder) return { none: true };
    const refused = await refusalFor(holder);
    if (refused) return { refused };
    // Tied since the read by sub above, by this same Google account (its other tab): read again.
    if (holder.googleSub === p.sub) continue;
    if (holder.googleSub !== undefined) return { refused: "other_account" };
    const user = await link(holder._id, p, now);
    if (user) return { user };
  }
  const holder = p.trusted
    ? await findUserByIdentifier({ channel: "email", value: p.email })
    : null;
  const other = holder?.googleSub !== undefined && holder.googleSub !== p.sub;
  return { refused: other ? "other_account" : "failed" };
}

async function signIn(
  user: UserDoc,
  isNewUser: boolean,
  existingToken: string | null,
  now: Date,
): Promise<SignedIn | { refused: GoogleRefusal }> {
  const opened = await openLoginSession({
    user,
    isNewUser,
    channel: "google",
    googleSub: user.googleSub,
    existingToken,
    now,
  });
  if ("refused" in opened) {
    return { refused: opened.refused === "unlinked" ? "failed" : opened.refused };
  }
  return { user: toPublicUser(user), isNewUser, ...opened };
}

export type CallbackResult = { next: string } & (
  | { kind: "signed_in"; session: SignedIn }
  | { kind: "continue"; pendingToken: string }
  | { kind: "refused"; reason: GoogleRefusal }
);

/**
 * Google's answer. The order is fixed: the cookie and `state` (no reads before they match), the
 * per-IP budget the email code's verify uses, the state's single use, Google's own error, the code
 * exchange and ID token, then the account.
 */
export async function finishCallback(i: {
  query: URLSearchParams;
  sealed: string | null;
  ipBucket: string;
  existingToken: string | null;
  now: Date;
}): Promise<CallbackResult> {
  const { query, now } = i;
  const flow = openGoogleFlow(i.sealed, now);
  if (!flow || !sameState(query.get("state") ?? "", flow.state)) {
    return { kind: "refused", reason: "expired", next: "/" };
  }
  const { next } = flow;
  const refuse = (reason: GoogleRefusal) => ({ kind: "refused" as const, reason, next });
  try {
    if (!(await spendIpBudget(i.ipBucket, now)).allowed) return refuse("wait");
    const used = createHash("sha256").update(flow.state).digest("hex");
    const first = { key: `google-state:${used}`, limit: 1, windowMs: GOOGLE_FLOW_MS, now };
    if (!(await hitRateLimit(first)).allowed) return refuse("expired");

    const iss = query.get("iss"); // RFC 9207, which Google supports
    if (iss !== null && iss !== GOOGLE_ISSUER) return refuse("failed");
    const error = query.get("error");
    if (error) return refuse(error === "access_denied" ? "cancelled" : "failed");
    const code = query.get("code");
    if (!code || code.length > 4096) return refuse("failed");

    const identity = await provider().exchange({
      code,
      codeVerifier: flow.verifier,
      nonce: flow.nonce,
      redirectUri: redirectUri(),
      now,
    });
    const email = identity.email === null ? null : normalizeEmail(identity.email);
    const name = PersonName.safeParse(identity.name);
    const pending: GooglePending = {
      sub: identity.sub,
      email: email ?? "",
      trusted: email !== null && googleProvesEmail(email, identity),
      name: name.success ? name.data : null,
    };
    const found = await resolveAccount(pending, now);
    if ("refused" in found) return refuse(found.refused);
    if ("none" in found) {
      if (email === null) return refuse("failed");
      // Nothing to sign up or link with an address Google has not checked (security review M1).
      if (!identity.emailVerified) return refuse("unverified");
      return { kind: "continue", pendingToken: await savePending(pending, now), next };
    }
    const session = await signIn(found.user, false, i.existingToken, now);
    if ("refused" in session) return refuse(session.refused);
    return { kind: "signed_in", session, next };
  } catch (err) {
    log.error("google sign-in failed", err);
    return refuse("failed");
  }
}

/** One per-IP budget with the email code's verify. */
const spendIpBudget = (ipBucket: string, now: Date) =>
  hitRateLimit({ key: `otp-verify:ip:${ipBucket}`, ...OTP_VERIFY_IP_LIMIT, now });

/**
 * Creates the account of a new customer whose address Google proved, with the sign-up details and
 * consents of every sign-up. The record is taken once; an account made meanwhile is resolved by the
 * same rules as the callback, never overwritten.
 */
export async function finishSignup(i: {
  pendingToken: string | null;
  signup: SignupInput;
  ipBucket: string;
  existingToken: string | null;
  now: Date;
}): Promise<SignedIn | { refused: GoogleRefusal | "email_code_required"; retryAfterSec?: number }> {
  const { now } = i;
  const ip = await spendIpBudget(i.ipBucket, now);
  if (!ip.allowed) return { refused: "wait", retryAfterSec: ip.retryAfterSec };
  const waiting = i.pendingToken && (await peekPending(i.pendingToken, now));
  if (!waiting) return { refused: "expired" };
  if (!waiting.trusted) return { refused: "email_code_required" };
  const p = await takePending(i.pendingToken!, now);
  if (!p) return { refused: "expired" };

  let found = await resolveAccount(p, now);
  let isNewUser = false;
  if ("none" in found) {
    try {
      const made = await findOrCreateUserByIdentifier({ channel: "email", value: p.email }, now, {
        name: i.signup.name,
        consents: signupConsents(i.signup, "google", now),
        googleSub: p.sub,
      });
      isNewUser = made.created;
      found = made.created ? { user: made.user } : await resolveAccount(p, now);
    } catch (err) {
      if ((err as { code?: number }).code !== 11000) throw err;
      found = await resolveAccount(p, now);
    }
  }
  if ("refused" in found) return found;
  if ("none" in found) return { refused: "failed" };
  return signIn(found.user, isNewUser, i.existingToken, now);
}

/**
 * Ties Google to the account an email code just opened, if the waiting record is for that same
 * address. Never fails the sign-in: false means nothing was tied.
 */
export async function linkAfterCode(i: {
  user: PublicUser;
  pendingToken: string | null;
  now: Date;
}): Promise<boolean> {
  if (!i.pendingToken || i.user.email === null) return false;
  try {
    const p = await takePending(i.pendingToken, i.now, i.user.email);
    if (!p) return false;
    const holder = await findUserByIdentifier({ channel: "email", value: p.email });
    if (!holder || holder._id.toHexString() !== i.user.id) return false;
    if (holder.googleSub === p.sub && holder.role === "customer") return true;
    return (await link(holder._id, p, i.now)) !== null;
  } catch (err) {
    log.error("google link failed", err);
    return false;
  }
}
