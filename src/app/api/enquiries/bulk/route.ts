import { getDeps } from "@/server/deps";
import { createBulkEnquiry } from "@/server/enquiries/enquiries";
import { BulkEnquiryInput, ENQUIRY_INBOX_CAP, ENQUIRY_IP_LIMIT } from "@/server/enquiries/rules";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import { log } from "@/server/log";
import { clientIp, ipBucket } from "@/server/security/client-ip";
import { assertSameOrigin } from "@/server/security/origin";
import { hitRateLimit } from "@/server/security/rate-limit";

/**
 * `POST /api/enquiries/bulk` (B1): a bulk-order enquiry from the store's form. No session needed.
 * Order: Origin (403 `bad_origin`) → the shared schema (415, 400 `invalid_request`) → 5 per hour
 * per IP (`enquiry:ip:<bucket>`, every post counts) → the honeypot (`website` filled: the same 201,
 * nothing stored or sent) → the inbox cap (`enquiry:inbox`, 20 emails an hour across all
 * enquiries) → store, and queue the inbox email in the same transaction while under the cap (past
 * it the enquiry is stored with `notified: false` and no email) → 201 `{ ok: true }`. The IP limit
 * is 429 `rate_limited` with `Retry-After`; nothing else refuses a buyer. Responses are `no-store`. Logs carry no field of the enquiry.
 */
export const POST = withErrors(async (req) => {
  assertSameOrigin(req);
  const { website, ...input } = await readJson(req, BulkEnquiryInput);
  const now = getDeps().now();
  const ip = await hitRateLimit({
    key: `enquiry:ip:${ipBucket(clientIp(req))}`,
    ...ENQUIRY_IP_LIMIT,
    now,
  });
  if (!ip.allowed) throw new HttpError(429, "rate_limited", ip.retryAfterSec);
  if (website) {
    log.info("enquiry honeypot");
    return jsonResponse({ ok: true }, { status: 201 });
  }
  const notify = (await hitRateLimit({ key: "enquiry:inbox", ...ENQUIRY_INBOX_CAP, now })).allowed;
  const id = await createBulkEnquiry(input, now, { notify });
  log.info("enquiry stored", { enquiryId: id.toHexString(), notified: notify });
  return jsonResponse({ ok: true }, { status: 201 });
});
