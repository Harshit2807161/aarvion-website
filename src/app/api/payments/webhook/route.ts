import { createHash } from "node:crypto";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, readCappedBytes, withErrors } from "@/server/http";
import { log } from "@/server/log";
import { handleRazorpayEvent, MalformedEventError } from "@/server/payments/webhook";
import { claimEvent, finishEvent } from "@/server/payments/webhook-events";

/** Razorpay's webhook bodies are a few KiB; anything over this is refused unread. */
const WEBHOOK_MAX_BYTES = 64 * 1024;
const EVENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const EVENT_NAME = /^[a-z_.]{1,64}$/;

/**
 * `POST /api/payments/webhook`: Razorpay's server-to-server webhook. No Origin check and no
 * session: it is authenticated by `x-razorpay-signature`, `HMAC-SHA256(webhook_secret, rawBody)`,
 * checked over the exact bytes received (a leading BOM included) before anything is parsed.
 *
 * - 413 `payload_too_large` over 64 KiB; 400 `bad_signature` (also a body that is not UTF-8);
 *   nothing is stored for either.
 * - The event id is `x-razorpay-event-id` (`^[A-Za-z0-9_-]{1,64}$`), else the SHA-256 hex of the
 *   body; `claimEvent` answers a handled event 200 `{ ok: true, duplicate: true }` and one still
 *   being handled 409 `in_progress` (Razorpay retries).
 * - 200 `{ ok: true }` once `handleRazorpayEvent` is done (an unknown event too).
 * - A signed event that is malformed (not JSON, or a handled event whose ids do not parse:
 *   `MalformedEventError`) is stored `rejected` and answered 200 `{ ok: true, rejected: true }`,
 *   never retried: Razorpay disables an endpoint that keeps failing. Any other thrown error marks
 *   the event `failed` and answers 500, so Razorpay retries and the retry takes it over.
 * - The event-id header is not signed, so a signed body replayed under a new id runs the handlers
 *   again: every handler must stay idempotent (ruling, O12 review m3).
 *
 * Logs carry the event id (redacted when it is the body hash; `eventIdKind` says which) and error
 * names only, never the body or another header value.
 */
export const POST = withErrors(async (req) => {
  const now = getDeps().now();
  const bytes = await readCappedBytes(req, WEBHOOK_MAX_BYTES);
  let raw: string;
  try {
    // `ignoreBOM`: keep a leading U+FEFF, so the HMAC covers exactly the bytes received.
    raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new HttpError(400, "bad_signature");
  }
  const signature = req.headers.get("x-razorpay-signature") ?? "";
  if (!getDeps().payments.verifyWebhookSignature(raw, signature)) {
    throw new HttpError(400, "bad_signature");
  }
  let payload: unknown;
  let malformed = false;
  try {
    payload = JSON.parse(raw);
  } catch {
    malformed = true;
  }

  const header = req.headers.get("x-razorpay-event-id") ?? "";
  const fromHeader = EVENT_ID.test(header);
  const id = fromHeader ? header : createHash("sha256").update(bytes).digest("hex");
  // The logger redacts the 64-hex body hash, so a line says which kind of id it was.
  const logIds = { eventId: id, eventIdKind: fromHeader ? ("header" as const) : ("hash" as const) };
  const name = (payload as { event?: unknown } | null)?.event;
  const event = typeof name === "string" && EVENT_NAME.test(name) ? name : "unknown";

  const claim = await claimEvent(id, event, now);
  if (claim.status === "duplicate") return jsonResponse({ ok: true, duplicate: true });
  if (claim.status === "in_progress") {
    return jsonResponse({ error: "in_progress" }, { status: 409 });
  }
  try {
    if (malformed) throw new MalformedEventError();
    await handleRazorpayEvent(payload, now);
  } catch (e) {
    if (e instanceof MalformedEventError) {
      log.error("webhook event rejected", undefined, logIds);
      await finishEvent(id, claim.token, "rejected", now, logIds.eventIdKind);
      return jsonResponse({ ok: true, rejected: true });
    }
    log.error("webhook event failed", e, logIds);
    await finishEvent(id, claim.token, "failed", now, logIds.eventIdKind);
    return jsonResponse({ error: "internal_error" }, { status: 500 });
  }
  await finishEvent(id, claim.token, "done", now, logIds.eventIdKind);
  return jsonResponse({ ok: true });
});
