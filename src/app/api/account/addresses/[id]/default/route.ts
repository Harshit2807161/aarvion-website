import { addressIdParam, listAddresses, setDefaultAddress } from "@/server/account/addresses";
import { withAccountUser } from "@/server/account/respond";
import { jsonResponse, withErrors } from "@/server/http";

/**
 * `POST /api/account/addresses/[id]/default` (no body): makes that address the only default.
 * 200 `{ addresses }`; 404 `not_found` (a malformed id, or one not in the caller's own book,
 * alike); 401; 403 (Origin); 429 (`account:user:<id>`, the shared `ACCOUNT_LIMIT`).
 */
export const POST = withErrors((req, ctx: { params: Promise<{ id: string }> }) =>
  withAccountUser(req, { mutation: true, limited: true }, async ({ auth, now, headers }) => {
    const id = await addressIdParam(ctx);
    const result = await setDefaultAddress(auth.user._id, id, now);
    if (!result.ok) return jsonResponse({ error: result.error }, { status: 404, headers });
    const addresses = await listAddresses(auth.user._id);
    return jsonResponse({ addresses }, { headers });
  }),
);
