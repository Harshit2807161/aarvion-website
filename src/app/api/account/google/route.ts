import { disconnectGoogle } from "@/server/account/google";
import { withAccountUser } from "@/server/account/respond";
import { jsonResponse, withErrors } from "@/server/http";

/** Disconnects Google from the caller's account; the email code stays the way in. */
export const DELETE = withErrors((req) =>
  withAccountUser(req, { mutation: true, limited: true }, async ({ auth, now, headers }) => {
    await disconnectGoogle(auth, now);
    return jsonResponse({ google: null }, { headers });
  }),
);
