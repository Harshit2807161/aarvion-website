import { connection } from "next/server";
import { readCookie, readSessionToken, sessionCookieHeader } from "@/server/auth/cookie";
import { finishCallback, type CallbackResult } from "@/server/auth/google";
import {
  clearCookie,
  GOOGLE_FLOW_COOKIE,
  GOOGLE_PENDING_COOKIE,
  shortCookie,
} from "@/server/auth/google-flow";
import { googleSignInOffered } from "@/server/auth/google-config";
import { getDeps } from "@/server/deps";
import { HttpError, withErrors } from "@/server/http";
import { log } from "@/server/log";
import { clientIp, ipBucket } from "@/server/security/client-ip";

/** The sign-in page, saying how Google ended (`continue`, or why it stopped). */
function loginPath(google: string, next: string): string {
  const query = new URLSearchParams({ google, ...(next === "/" ? {} : { next }) });
  return `/login?${query}`;
}

/**
 * Where Google sends the browser back. Always a redirect to one of our own paths, and the
 * attempt's cookie is cleared whatever happened.
 */
export const GET = withErrors(async (req) => {
  await connection();
  if (!googleSignInOffered()) throw new HttpError(404, "not_found");
  let result: CallbackResult;
  try {
    result = await finishCallback({
      query: new URL(req.url).searchParams,
      sealed: readCookie(req, GOOGLE_FLOW_COOKIE),
      ipBucket: ipBucket(clientIp(req)),
      existingToken: readSessionToken(req),
      now: getDeps().now(),
    });
  } catch (err) {
    // Even a fault before the attempt is read (a missing OTP_PEPPER) clears it and says so.
    log.error("google callback failed", err);
    result = { kind: "refused", reason: "failed", next: "/" };
  }
  const headers = new Headers({ "Cache-Control": "no-store" });
  headers.append("Set-Cookie", clearCookie(GOOGLE_FLOW_COOKIE));
  if (result.kind === "signed_in") {
    const { token, kind } = result.session;
    headers.append("Set-Cookie", sessionCookieHeader(token, kind));
    headers.append("Set-Cookie", clearCookie(GOOGLE_PENDING_COOKIE));
    headers.set("Location", result.next);
  } else if (result.kind === "continue") {
    headers.append("Set-Cookie", shortCookie(GOOGLE_PENDING_COOKIE, result.pendingToken));
    headers.set("Location", loginPath("continue", result.next));
  } else {
    headers.set("Location", loginPath(result.reason, result.next));
  }
  return new Response(null, { status: 303, headers });
});
