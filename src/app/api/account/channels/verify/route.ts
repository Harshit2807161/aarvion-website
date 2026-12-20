import { VerifyChannelBody, refuseStaff, verifyChannelCode } from "@/server/account/channels";
import { withAccountUser } from "@/server/account/respond";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import { clientIp, ipBucket } from "@/server/security/client-ip";

/**
 * `POST /api/account/channels/verify`: checks the link code and moves the phone or email to the
 * caller's account. 200 `{ change: "added" | "changed", profile }` (a change ends the account's
 * other sessions); 400 `invalid_code` (wrong, expired, or a code for another purpose or user);
 * 401; 403 (Origin, `staff_account`, or `reauth_required`: adding or replacing a channel needs a session under 10 minutes old; `phone_codes_off` for a phone while SMS is off); 409 `identifier_taken` (only after a correct code);
 * 429 `too_many_attempts` or `rate_limited` with `Retry-After`. Audited `account.channel_add` or
 * `account.channel_change` with the channel name only.
 */
export const POST = withErrors((req) =>
  withAccountUser(req, { mutation: true, limited: false }, async (ctx) => {
    refuseStaff(ctx.auth);
    const body = await readJson(req, VerifyChannelBody);
    const result = await verifyChannelCode({
      auth: ctx.auth,
      channel: body.channel,
      identifier: body.identifier,
      code: body.code,
      ipBucket: ipBucket(clientIp(req)),
      now: ctx.now,
    });
    if (result.ok) {
      return jsonResponse(
        { change: result.change, profile: result.profile },
        { headers: ctx.headers },
      );
    }
    switch (result.error) {
      case "invalid_code":
        throw new HttpError(400, "invalid_code");
      case "reauth_required":
        throw new HttpError(403, "reauth_required");
      case "identifier_taken":
        throw new HttpError(409, "identifier_taken");
      case "too_many_attempts":
      case "rate_limited":
        throw new HttpError(429, result.error, result.retryAfterSec);
    }
  }),
);
