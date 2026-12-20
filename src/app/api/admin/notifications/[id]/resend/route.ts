import { ObjectId } from "mongodb";
import { z } from "zod";
import { limitStaff, requireStaff } from "@/server/admin/guard";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import { log } from "@/server/log";
import { requeueNotification } from "@/server/notifications/outbox";
import { isUnknownCommit } from "@/server/prescriptions/upload";
import { assertSameOrigin } from "@/server/security/origin";

const OBJECT_ID = /^[0-9a-f]{24}$/;
const UNCONFIRMED_RETRY_SEC = 5;
/**
 * `confirmUnknownSms` is the staff member's record that they checked the customer did not get an
 * `outcome_unknown` message. The name is the plan's; it covers an SMS and an email (ruling R7).
 */
const Body = z.strictObject({ confirmUnknownSms: z.boolean() });

/**
 * `POST /api/admin/notifications/[id]/resend` (capability `notify.act`: operations and admin):
 * `requeueNotification`. 200 `{ newId }`; 404 `not_found`; 409 `not_dead` | `sms_off` | `stale` |
 * `already_resent` | `resend_limit` | `confirm_required`; 503 `resend_unconfirmed` (retryable) when the commit's
 * outcome is unknown: the copy may exist, and a resend then answers 409 `already_resent`.
 */
export const POST = withErrors(async (req, { params }: { params: Promise<{ id: string }> }) => {
  assertSameOrigin(req);
  const staff = await requireStaff(req, "notify.act");
  const { id } = await params;
  if (!OBJECT_ID.test(id)) throw new HttpError(404, "not_found");
  const now = getDeps().now();
  await limitStaff(staff, "mutate", now);
  const { confirmUnknownSms } = await readJson(req, Body);

  let result;
  try {
    result = await requeueNotification({ id: new ObjectId(id), confirmUnknownSms, staff, now });
  } catch (e) {
    if (!isUnknownCommit(e)) throw e;
    log.error("notification resend commit unknown", e);
    return jsonResponse(
      { error: "resend_unconfirmed", retryable: true, retryAfterSec: UNCONFIRMED_RETRY_SEC },
      { status: 503, headers: { "Retry-After": String(UNCONFIRMED_RETRY_SEC) } },
    );
  }
  if (result.ok) return jsonResponse({ newId: result.newId });
  throw new HttpError(result.error === "not_found" ? 404 : 409, result.error);
});
