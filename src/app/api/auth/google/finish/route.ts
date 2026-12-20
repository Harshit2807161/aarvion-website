import { z } from "zod";
import { readSessionToken, readToken, sessionCookieHeader } from "@/server/auth/cookie";
import { finishSignup } from "@/server/auth/google";
import { clearCookie, GOOGLE_PENDING_COOKIE } from "@/server/auth/google-flow";
import { googleSignInOffered } from "@/server/auth/google-config";
import { SignupInput } from "@/server/auth/login";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import { clientIp, ipBucket } from "@/server/security/client-ip";
import { assertSameOrigin } from "@/server/security/origin";

const Body = z.strictObject({ signup: SignupInput });

const STATUS = {
  wait: 429,
  expired: 400,
  failed: 500,
  cancelled: 400,
  staff: 403,
  suspended: 403,
  other_account: 409,
  email_code_required: 409,
  unverified: 400,
} as const;

/** The sign-up details of a new customer whose address Google proved: creates the account. */
export const POST = withErrors(async (req) => {
  if (!googleSignInOffered()) throw new HttpError(404, "not_found");
  assertSameOrigin(req);
  const { signup } = await readJson(req, Body);
  const result = await finishSignup({
    pendingToken: readToken(req, GOOGLE_PENDING_COOKIE),
    signup,
    ipBucket: ipBucket(clientIp(req)),
    existingToken: readSessionToken(req),
    now: getDeps().now(),
  });
  if ("refused" in result) {
    const code = result.refused === "wait" ? "rate_limited" : result.refused;
    throw new HttpError(STATUS[result.refused], code, result.retryAfterSec);
  }
  const headers = new Headers();
  headers.append("Set-Cookie", sessionCookieHeader(result.token, result.kind));
  headers.append("Set-Cookie", clearCookie(GOOGLE_PENDING_COOKIE));
  return jsonResponse({ user: result.user, isNewUser: result.isNewUser }, { headers });
});
