import { readSessionToken, readToken, sessionCookieHeader } from "@/server/auth/cookie";
import { linkAfterCode } from "@/server/auth/google";
import { clearCookie, GOOGLE_PENDING_COOKIE } from "@/server/auth/google-flow";
import { VerifyOtpBody, verifyOtpAndLogin } from "@/server/auth/login";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import { assertSameOrigin } from "@/server/security/origin";
import { clientIp, ipBucket } from "@/server/security/client-ip";

export const POST = withErrors(async (req) => {
  assertSameOrigin(req);
  const body = await readJson(req, VerifyOtpBody);
  const now = getDeps().now();
  const result = await verifyOtpAndLogin({
    channel: body.channel,
    identifier: body.identifier,
    code: body.code,
    signup: body.signup,
    ipBucket: ipBucket(clientIp(req)),
    existingToken: readSessionToken(req),
    now,
  });
  if (result.ok) {
    const headers = new Headers({ "Set-Cookie": sessionCookieHeader(result.token, result.kind) });
    const { user, isNewUser } = result;
    // Only an email code proves the address Google gave, never a phone code on the same account.
    if (!body.google || body.channel !== "email")
      return jsonResponse({ user, isNewUser }, { headers });
    const pendingToken = readToken(req, GOOGLE_PENDING_COOKIE);
    const googleLinked = await linkAfterCode({ user, pendingToken, now });
    headers.append("Set-Cookie", clearCookie(GOOGLE_PENDING_COOKIE));
    return jsonResponse({ user, isNewUser, googleLinked }, { headers });
  }
  switch (result.error) {
    case "too_many_attempts":
    case "rate_limited":
      throw new HttpError(429, result.error, result.retryAfterSec);
    case "invalid_code":
      throw new HttpError(400, "invalid_code");
    // The code was right but the identifier is new: the client asks for the sign-up details.
    case "signup_required":
      throw new HttpError(409, "signup_required");
    // Only after a correct code, so it reveals nothing to someone without the code.
    case "account_suspended":
      throw new HttpError(403, "account_suspended");
  }
});
