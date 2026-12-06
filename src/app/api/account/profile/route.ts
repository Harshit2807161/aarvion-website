import { connection } from "next/server";
import { ProfilePatch, getProfile, updateName } from "@/server/account/profile";
import { withAccountUser } from "@/server/account/respond";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";

/** `GET /api/account/profile`: the caller's own profile. 200 `{ profile }`; 401. Not limited. */
export const GET = withErrors(async (req) => {
  await connection();
  return withAccountUser(req, { mutation: false, limited: false }, async ({ auth, headers }) => {
    const profile = await getProfile(auth.user._id);
    if (!profile) throw new HttpError(401, "unauthenticated");
    return jsonResponse({ profile }, { headers });
  });
});

/**
 * `PATCH /api/account/profile` (`ProfilePatch`: `{ name }`): 200 `{ profile }`; 400; 401; 403
 * (Origin); 429 (`account:user:<id>`, shared with every account mutation). Audited as
 * `account.profile` with the field name only; the name itself is never logged or audited.
 */
export const PATCH = withErrors((req) =>
  withAccountUser(req, { mutation: true, limited: true }, async ({ auth, now, headers }) => {
    const { name } = await readJson(req, ProfilePatch);
    const profile = await updateName(auth.user._id, name, now);
    return jsonResponse({ profile }, { headers });
  }),
);
