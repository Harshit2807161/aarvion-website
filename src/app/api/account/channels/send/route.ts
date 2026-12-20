import { SendOtpBody } from "@/server/auth/login";
import { refuseStaff, sendChannelCode } from "@/server/account/channels";
import { withAccountUser } from "@/server/account/respond";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import { clientIp, ipBucket } from "@/server/security/client-ip";

/**
 * `POST /api/account/channels/send` (`SendOtpBody`): sends a link code to a phone or email the
 * signed-in customer wants to add or switch to. 200 `{ ok, resendAfterSec: 30 }` (the same for a
 * number another account holds); 400 `invalid_identifier`; 401; 403 (Origin, `staff_account`, or `reauth_required`: adding or replacing a channel needs a session under 10 minutes old);
 * 403 `phone_codes_off` for a phone while SMS is off; 409 `unchanged` (it is already the verified value); 429 `resend_cooldown` or `rate_limited`
 * with `Retry-After`; 503 `delivery_failed`. Not under the shared account limit: it has its own.
 */
export const POST = withErrors((req) =>
  withAccountUser(req, { mutation: true, limited: false }, async ({ auth, now, headers }) => {
    refuseStaff(auth);
    const body = await readJson(req, SendOtpBody);
    const result = await sendChannelCode({
      auth,
      channel: body.channel,
      identifier: body.identifier,
      ipBucket: ipBucket(clientIp(req)),
      now,
    });
    if (result.ok) {
      return jsonResponse({ ok: true, resendAfterSec: result.resendAfterSec }, { headers });
    }
    switch (result.error) {
      case "invalid_identifier":
        throw new HttpError(400, "invalid_identifier");
      case "reauth_required":
        throw new HttpError(403, "reauth_required");
      case "unchanged":
        throw new HttpError(409, "unchanged");
      case "resend_cooldown":
      case "rate_limited":
        throw new HttpError(429, result.error, result.retryAfterSec);
      case "delivery_failed":
        throw new HttpError(503, "delivery_failed");
    }
  }),
);
