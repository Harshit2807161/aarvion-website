// Ruling F15: `next/navigation` is the single framework import allowed under src/server/**.
import { unstable_rethrow } from "next/navigation";
import { requireUser, sessionRefreshHeaders, type AuthContext } from "../auth/guards.ts";
import { getDeps } from "../deps.ts";
import { HttpError, jsonResponse } from "../http.ts";
import { log } from "../log.ts";
import { assertSameOrigin } from "../security/origin.ts";
import { hitRateLimit } from "../security/rate-limit.ts";

/** One budget for every account mutation (`account:user:<userIdHex>`), O3's address POST included. */
export const ACCOUNT_LIMIT = { limit: 60, windowMs: 3_600_000 } as const;

export type AccountContext = { auth: AuthContext; now: Date; headers: Headers };

/**
 * The shared frame of every `/api/account/**` handler. In order: Origin (when `mutation`), then
 * `requireUser` (a suspended user is signed out there), then the refresh headers, then the shared
 * `ACCOUNT_LIMIT` (when `limited`), then `fn`. An Origin or session failure throws before the
 * session is read, so call this inside `withErrors`. From the session on, every answer carries
 * `headers` (the session already slid, so the cookie must slide too), errors included: an
 * `HttpError` becomes `{ error[, retryAfterSec] }` with its status and `Retry-After`; anything else
 * is logged by error name only (account data is personal) and answers 500 `internal_error`.
 */
export async function withAccountUser(
  req: Request,
  opts: { mutation: boolean; limited: boolean },
  fn: (ctx: AccountContext) => Promise<Response>,
): Promise<Response> {
  if (opts.mutation) assertSameOrigin(req);
  const auth = await requireUser(req);
  const headers = sessionRefreshHeaders(auth);
  try {
    const now = getDeps().now();
    if (opts.limited) {
      const hit = await hitRateLimit({
        key: `account:user:${auth.user._id.toHexString()}`,
        ...ACCOUNT_LIMIT,
        now,
      });
      if (!hit.allowed) throw new HttpError(429, "rate_limited", hit.retryAfterSec);
    }
    return await fn({ auth, now, headers });
  } catch (err) {
    unstable_rethrow(err);
    if (err instanceof HttpError) {
      if (err.retryAfterSec !== undefined) headers.set("Retry-After", String(err.retryAfterSec));
      const body =
        err.retryAfterSec !== undefined
          ? { error: err.code, retryAfterSec: err.retryAfterSec }
          : { error: err.code };
      return jsonResponse(body, { status: err.status, headers });
    }
    // `log` keeps the error name only: messages can carry a name, a phone, an email or address text.
    log.error("account route error", err);
    return jsonResponse({ error: "internal_error" }, { status: 500, headers });
  }
}
