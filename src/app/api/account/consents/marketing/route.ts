import { MarketingBody, setMarketingConsent } from "@/server/account/profile";
import { withAccountUser } from "@/server/account/respond";
import { jsonResponse, readJson, withErrors } from "@/server/http";

/**
 * `PUT /api/account/consents/marketing` (`MarketingBody`: `{ optedIn }`): 200 `{ profile }`
 * (a repeat of the stored choice keeps its time and adds no audit row); 409 `no_consent_record`
 * (no sign-up consent stored); 400; 401; 403 (Origin); 429 (`account:user:<id>`, shared).
 */
export const PUT = withErrors((req) =>
  withAccountUser(req, { mutation: true, limited: true }, async ({ auth, now, headers }) => {
    const { optedIn } = await readJson(req, MarketingBody);
    const result = await setMarketingConsent(auth.user._id, optedIn, now);
    if (!result.ok) return jsonResponse({ error: result.error }, { status: 409, headers });
    return jsonResponse({ profile: result.profile }, { headers });
  }),
);
