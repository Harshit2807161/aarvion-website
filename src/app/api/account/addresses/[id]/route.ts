import {
  AddressInput,
  addressIdParam,
  deleteAddress,
  listAddresses,
  updateAddress,
} from "@/server/account/addresses";
import { withAccountUser } from "@/server/account/respond";
import { jsonResponse, readJson, withErrors } from "@/server/http";

type Ctx = { params: Promise<{ id: string }> };

/**
 * `PUT /api/account/addresses/[id]` (an `AddressInput`): 200 `{ address, addresses }`; 404
 * `not_found` (a malformed id, or one not in the caller's own book, alike); 400; 401; 403
 * (Origin); 429 (`account:user:<id>`, the shared `ACCOUNT_LIMIT`). `id`, the creation date and
 * the default flag are kept; `makeDefault: true` moves the default here. Nothing is logged.
 */
export const PUT = withErrors((req, ctx: Ctx) =>
  withAccountUser(req, { mutation: true, limited: true }, async ({ auth, now, headers }) => {
    const id = await addressIdParam(ctx);
    const input = await readJson(req, AddressInput);
    const result = await updateAddress(auth.user._id, id, input, now);
    if (!result.ok) return jsonResponse({ error: result.error }, { status: 404, headers });
    const addresses = await listAddresses(auth.user._id);
    return jsonResponse({ address: result.address, addresses }, { headers });
  }),
);

/**
 * `DELETE /api/account/addresses/[id]`: 200 `{ addresses }` (when the default goes, the newest
 * remaining address becomes the default); 404 `not_found`; 401; 403; 429. Placed orders keep their
 * own address snapshot.
 */
export const DELETE = withErrors((req, ctx: Ctx) =>
  withAccountUser(req, { mutation: true, limited: true }, async ({ auth, now, headers }) => {
    const id = await addressIdParam(ctx);
    const result = await deleteAddress(auth.user._id, id, now);
    if (!result.ok) return jsonResponse({ error: result.error }, { status: 404, headers });
    const addresses = await listAddresses(auth.user._id);
    return jsonResponse({ addresses }, { headers });
  }),
);
