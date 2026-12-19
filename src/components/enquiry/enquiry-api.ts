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

/** What the form can start with for a signed-in customer: their own name, mobile and email. */
export type SessionContact = { name: string; phone: string; email: string };

const str = (v: unknown) => (typeof v === "string" ? v : "");

/**
 * The signed-in customer's contact details from `GET /api/auth/session`, the mobile as the form's
 * 10 digits (stored as +91…). Null when signed out or on any failure: the form simply stays empty.
 */
export async function fetchSessionContact(): Promise<SessionContact | null> {
  try {
    const res = await fetch("/api/auth/session", {
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const user = ((await res.json()) as { user?: Record<string, unknown> | null } | null)?.user;
    if (!user || typeof user !== "object") return null;
    return {
      name: str(user.name),
      phone: str(user.phone).replace(/^\+91/, ""),
      email: str(user.email),
    };
  } catch {
    return null;
  }
}
