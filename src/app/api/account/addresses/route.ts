import { unstable_rethrow } from "next/navigation";
import { connection } from "next/server";
import { AddressInput, addAddress, listAddresses } from "@/server/account/addresses";
import { requireUser, sessionRefreshHeaders } from "@/server/auth/guards";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import { assertSameOrigin } from "@/server/security/origin";
import { hitRateLimit } from "@/server/security/rate-limit";

/** `GET /api/account/addresses`: the caller's address book, default first. 200 `{ addresses }`; 401. */
export const GET = withErrors(async (req) => {
  await connection();
  const auth = await requireUser(req);
  const addresses = await listAddresses(auth.user._id);
  return jsonResponse({ addresses }, { headers: sessionRefreshHeaders(auth) });
});

/**
 * `POST /api/account/addresses` (an `AddressInput`): 201 `{ address, addresses }`, or 200 with the
 * same body when an address with the same fields is already stored (a retry after a lost reply
 * adds nothing; `makeDefault` still applies); 409
 * `address_limit` (10 stored); 400; 401; 403; 429. `account:user:<id>` 60 an hour. An address is
 * personal data: nothing in it is logged. Once the session is read, every response, errors
 * included, carries `sessionRefreshHeaders` (the session already slid, so the cookie must too).
 */
export const POST = withErrors(async (req) => {
  assertSameOrigin(req);
  const auth = await requireUser(req);
  const headers = sessionRefreshHeaders(auth);
  try {
    const now = getDeps().now();
    const limited = await hitRateLimit({
      key: `account:user:${auth.user._id.toHexString()}`,
      limit: 60,
      windowMs: 60 * 60_000,
      now,
    });
    if (!limited.allowed) throw new HttpError(429, "rate_limited", limited.retryAfterSec);
    const input = await readJson(req, AddressInput);
    const result = await addAddress(auth.user._id, input, now);
    if (!result.ok) return jsonResponse({ error: result.error }, { status: 409, headers });
    const addresses = await listAddresses(auth.user._id);
    return jsonResponse(
      { address: result.address, addresses },
      { status: result.existing ? 200 : 201, headers },
    );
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
    // The error name only: messages can carry identifiers or address text.
    console.error("route error", err instanceof Error ? err.name : "unknown");
    return jsonResponse({ error: "internal_error" }, { status: 500, headers });
  }
});
