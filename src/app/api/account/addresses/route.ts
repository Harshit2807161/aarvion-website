import { connection } from "next/server";
import { AddressInput, addAddress, listAddresses } from "@/server/account/addresses";
import { withAccountUser } from "@/server/account/respond";
import { jsonResponse, readJson, withErrors } from "@/server/http";

/** `GET /api/account/addresses`: the caller's address book, default first. 200 `{ addresses }`; 401. */
export const GET = withErrors(async (req) => {
  await connection();
  return withAccountUser(req, { mutation: false, limited: false }, async ({ auth, headers }) => {
    const addresses = await listAddresses(auth.user._id);
    return jsonResponse({ addresses }, { headers });
  });
});

/**
 * `POST /api/account/addresses` (an `AddressInput`): 201 `{ address, addresses }`, or 200 with the
 * same body when an address with the same fields is already stored (a retry after a lost reply
 * adds nothing; `makeDefault` still applies); 409
 * `address_limit` (10 stored); 400; 401; 403; 429 (`account:user:<id>`, the shared
 * `ACCOUNT_LIMIT`). An address is personal data: nothing in it is logged. `withAccountUser` puts
 * the session refresh headers on every response once the session is read, errors included.
 */
export const POST = withErrors((req) =>
  withAccountUser(req, { mutation: true, limited: true }, async ({ auth, now, headers }) => {
    const input = await readJson(req, AddressInput);
    const result = await addAddress(auth.user._id, input, now);
    if (!result.ok) return jsonResponse({ error: result.error }, { status: 409, headers });
    const addresses = await listAddresses(auth.user._id);
    return jsonResponse(
      { address: result.address, addresses },
      { status: result.existing ? 200 : 201, headers },
    );
  }),
);
