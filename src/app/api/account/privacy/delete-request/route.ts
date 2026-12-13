import { connection } from "next/server";
import { withAccountUser } from "@/server/account/respond";
import { HttpError, jsonResponse, withErrors } from "@/server/http";
import { getDeleteRequest, openDeleteRequest } from "@/server/privacy/requests";
import { hitRateLimit } from "@/server/security/rate-limit";

const REQUEST_LIMIT = { limit: 3, windowMs: 24 * 3_600_000 } as const;

/**
 * `POST /api/account/privacy/delete-request`: asks for the caller's account to be deleted (DPDP
 * right to erasure). 201 `{ id, status: "open" }` for a new request, or 200 with the one already
 * open (a repeat adds nothing); 401; 403 (Origin); 429 (`privacy:request:<userIdHex>`, 3 per
 * 24 h, every call counts, with `Retry-After`). The owner decides with `pnpm privacy`; nothing is
 * deleted here. The `privacy.request` audit row commits with a new request.
 */
export const POST = withErrors((req) =>
  withAccountUser(req, { mutation: true, limited: false }, async ({ auth, now, headers }) => {
    const userId = auth.user._id;
    const hit = await hitRateLimit({
      key: `privacy:request:${userId.toHexString()}`,
      ...REQUEST_LIMIT,
      now,
    });
    if (!hit.allowed) throw new HttpError(429, "rate_limited", hit.retryAfterSec);
    const { id, created } = await openDeleteRequest(userId, now);
    return jsonResponse({ id, status: "open" }, { status: created ? 201 : 200, headers });
  }),
);

/**
 * `GET /api/account/privacy/delete-request`: 200 `{ request }`, the caller's latest request
 * (`{ id, status, reason, createdAt, closedAt }`, `reason` set when it was refused) or `null`;
 * 401. The account page shows it.
 */
export const GET = withErrors(async (req) => {
  await connection();
  return withAccountUser(req, { mutation: false, limited: false }, async ({ auth, headers }) => {
    const found = await getDeleteRequest(auth.user._id);
    const request = found && {
      id: found.id,
      status: found.status,
      reason: found.reason,
      createdAt: found.createdAt.toISOString(),
      closedAt: found.closedAt?.toISOString() ?? null,
    };
    return jsonResponse({ request }, { headers });
  });
});
