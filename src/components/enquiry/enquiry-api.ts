/**
 * The browser call to `POST /api/enquiries/bulk`. Never throws: a transport failure, a 15 s
 * timeout, or an answer without a plain error code is `network`. Nothing is logged: the body is
 * the buyer's personal data.
 */
import type { BulkEnquiryBody } from "@/server/enquiries/rules";

export type EnquiryResult = { ok: true } | { ok: false; error: string; retryAfterSec?: number };

const CODE = /^[a-z][a-z_]{0,39}$/;

export async function postEnquiry(body: BulkEnquiryBody): Promise<EnquiryResult> {
  try {
    const res = await fetch("/api/enquiries/bulk", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 201) return { ok: true };
    const json = (await res.json().catch(() => null)) as {
      error?: unknown;
      retryAfterSec?: unknown;
    } | null;
    const error = typeof json?.error === "string" && CODE.test(json.error) ? json.error : "network";
    const retry = json?.retryAfterSec;
    return typeof retry === "number"
      ? { ok: false, error, retryAfterSec: retry }
      : { ok: false, error };
  } catch {
    return { ok: false, error: "network" };
  }
}
