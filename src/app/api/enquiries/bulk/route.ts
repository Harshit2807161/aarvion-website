import { getDeps } from "@/server/deps";
import { createBulkEnquiry } from "@/server/enquiries/enquiries";
import {
  BulkEnquiryInput,
  ENQUIRY_EMAIL_LIMIT,
  ENQUIRY_IP_LIMIT,
  ENQUIRY_PHONE_LIMIT,
} from "@/server/enquiries/rules";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import { log } from "@/server/log";
import { clientIp, ipBucket } from "@/server/security/client-ip";
import { assertSameOrigin } from "@/server/security/origin";
import { hitRateLimit } from "@/server/security/rate-limit";

/**
 * `POST /api/enquiries/bulk` (B1): a bulk-order enquiry from the store's form. No session needed.
 * Order: Origin (403 `bad_origin`) → the shared schema (415, 400 `invalid_request`) → 5 per hour
 * per IP (`enquiry:ip:<bucket>`, every post counts) → the honeypot (`website` filled: the same 201,
 * nothing stored or sent) → 3 per day per phone (`enquiry:phone:<+91…>`) → 3 per day per email
 * (`enquiry:email:<email>`) → store and queue the
 * inbox email in one transaction → 201 `{ ok: true }`. A limit is 429 `rate_limited` with
 * `Retry-After`. Responses are `no-store`. Logs carry no field of the enquiry.
 */
export const POST = withErrors(async (req) => {
  assertSameOrigin(req);
  const { website, ...input } = await readJson(req, BulkEnquiryInput);
  const now = getDeps().now();
  const limit = async (key: string, rule: { limit: number; windowMs: number }) => {
    const hit = await hitRateLimit({ key, ...rule, now });
    if (!hit.allowed) throw new HttpError(429, "rate_limited", hit.retryAfterSec);
  };
  await limit(`enquiry:ip:${ipBucket(clientIp(req))}`, ENQUIRY_IP_LIMIT);
  if (website) {
    log.info("enquiry honeypot");
    return jsonResponse({ ok: true }, { status: 201 });
  }
  await limit(`enquiry:phone:${input.phone}`, ENQUIRY_PHONE_LIMIT);
  await limit(`enquiry:email:${input.email}`, ENQUIRY_EMAIL_LIMIT);
  const id = await createBulkEnquiry(input, now);
  log.info("enquiry stored", { enquiryId: id.toHexString() });
  return jsonResponse({ ok: true }, { status: 201 });
});
