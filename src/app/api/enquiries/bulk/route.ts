import { createHash } from "node:crypto";
import { z } from "zod";
import { getDeps } from "@/server/deps";
import { createBulkEnquiry } from "@/server/enquiries/enquiries";
import {
  BulkEnquiryInput,
  ENQUIRY_ACK_LIMIT,
  ENQUIRY_INBOX_CAP,
  ENQUIRY_IP_LIMIT,
} from "@/server/enquiries/rules";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import { log } from "@/server/log";
import { clientIp, ipBucket } from "@/server/security/client-ip";
import { assertSameOrigin } from "@/server/security/origin";
import { hitRateLimit } from "@/server/security/rate-limit";

/** The 400 code for a refused field, so the page can name it; anything else is `invalid_request`. */
const FIELD_CODES: Record<string, string> = {
  name: "invalid_name",
  phone: "invalid_phone",
  email: "invalid_email",
  request: "invalid_request_text",
};

/**
 * `POST /api/enquiries/bulk` (B1): a bulk-order enquiry from the store's form. No session needed.
 * Order: Origin (403 `bad_origin`) → the shared schema (415; 400 `invalid_name`,
 * `invalid_phone`, `invalid_email` or `invalid_request_text` for the first refused field, else
 * `invalid_request`) → 5 per hour
 * per IP (`enquiry:ip:<bucket>`, every post counts) → the honeypot (`website` filled: the same 201,
 * nothing stored or sent) → the inbox cap (`enquiry:inbox`, 20 emails an hour across all
 * enquiries) → store, and queue the inbox email in the same transaction while under the cap (past
 * it the enquiry is stored with `notified: false` and no email), and the buyer's acknowledgement with
 * it, at most one a day per address (`enquiry:ack:<hash>`; past it none is queued) → 201 `{ ok: true }`. The IP limit
 * is 429 `rate_limited` with `Retry-After`; nothing else refuses a buyer. Responses are `no-store`. Logs carry no field of the enquiry.
 */
export const POST = withErrors(async (req) => {
  assertSameOrigin(req);
  const parsed = BulkEnquiryInput.safeParse(await readJson(req, z.unknown()));
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    throw new HttpError(
      400,
      (typeof field === "string" && FIELD_CODES[field]) || "invalid_request",
    );
  }
  const { website, ...input } = parsed.data;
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
  // Counted per mailbox (`name+tag@` is `name@`), on a hash, so the limiter holds no address.
  const mailbox = input.email.replace(/\+[^@]*@/, "@");
  const acknowledge =
    notify &&
    (
      await hitRateLimit({
        key: `enquiry:ack:${createHash("sha256").update(mailbox).digest("hex")}`,
        ...ENQUIRY_ACK_LIMIT,
        now,
      })
    ).allowed;
  const id = await createBulkEnquiry(input, now, { notify, acknowledge });
  log.info("enquiry stored", { enquiryId: id.toHexString(), notified: notify });
  return jsonResponse({ ok: true }, { status: 201 });
});
