/**
 * Browser client for the login endpoints. It talks to the HTTP contracts only and never imports
 * `src/server/auth/**`. No function throws: a transport failure, a timeout, a non-JSON body or
 * any unexpected status all become a safe `ok: false` result ("network"), except a 400 on send
 * (`invalid_identifier`) and a 400 or 413 on verify with a signup (`signup_required`), where the
 * status wins whatever the body. `signOut` is the exception that reads no body. Nothing here logs; the
 * identifier, code and name are personal data.
 */

import { CART_GUEST_STORAGE_KEY } from "@/lib/cart/cart";
import { call, type Json, type Reply, REQUEST_TIMEOUT_MS, timeoutSignal } from "./session-call";

export type Channel = "phone" | "email";

/** Pinned to the server's `SignupInput` by a type-level test. Name rules are enforced server-side. */
export type SignupPayload = {
  name: string;
  adult: true;
  termsPrivacy: true;
  marketing: boolean;
};

export type SendResult =
  | { ok: true }
  | {
      ok: false;
      error:
        | "invalid_identifier"
        | "resend_cooldown"
        | "rate_limited"
        | "delivery_failed"
        | "phone_codes_off"
        | "network";
      retryAfterSec?: number;
    };

export type VerifyResult =
  | { ok: true; isNewUser: boolean; user: { name: string | null } }
  | {
      ok: false;
      error:
        | "invalid_code"
        | "too_many_attempts"
        | "rate_limited"
        | "signup_required"
        | "phone_codes_off"
        | "network";
      retryAfterSec?: number;
    };

function post(path: string, payload: unknown): Promise<Reply> {
  return call(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

function retryAfter(body: Json | null): { retryAfterSec?: number } {
  const v = body?.retryAfterSec;
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? { retryAfterSec: v } : {};
}

const SEND_ERRORS = [
  "invalid_identifier",
  "resend_cooldown",
  "rate_limited",
  "delivery_failed",
  // 403: SMS is off (SMS_PROVIDER=none), as on a page loaded before the switch.
  "phone_codes_off",
] as const;
const VERIFY_ERRORS = [
  "invalid_code",
  "too_many_attempts",
  "rate_limited",
  "signup_required",
  "phone_codes_off",
] as const;

export async function sendCode(channel: Channel, identifier: string): Promise<SendResult> {
  const r = await post("/api/auth/otp/send", { channel, identifier });
  if (!r) return { ok: false, error: "network" };
  // A 2xx that is not the expected JSON (a proxy page, a service worker) must not read as "sent".
  if (r.ok) return r.body?.ok === true ? { ok: true } : { ok: false, error: "network" };
  const known = SEND_ERRORS.find((e) => e === r.body?.error);
  if (!known) {
    // A 400 here (invalid_request, invalid_json) can only be the identifier: channel is typed.
    return { ok: false, error: r.status === 400 ? "invalid_identifier" : "network" };
  }
  return { ok: false, error: known, ...retryAfter(r.body) };
}

export async function verifyCode(
  channel: Channel,
  identifier: string,
  code: string,
  signup?: SignupPayload,
): Promise<VerifyResult> {
  const payload = signup
    ? { channel, identifier, code, signup: { ...signup, name: signup.name.trim() } }
    : { channel, identifier, code };
  const r = await post("/api/auth/otp/verify", payload);
  if (!r) return { ok: false, error: "network" };
  if (r.ok) {
    const user = r.body?.user;
    if (!user || typeof user !== "object" || typeof r.body?.isNewUser !== "boolean") {
      return { ok: false, error: "network" };
    }
    const name = (user as Json).name;
    return {
      ok: true,
      isNewUser: r.body.isNewUser,
      user: { name: typeof name === "string" ? name : null },
    };
  }
  const known = VERIFY_ERRORS.find((e) => e === r.body?.error);
  if (!known) {
    // adult, termsPrivacy and marketing are fixed by type, so when the server refuses the signup
    // body (400 invalid_request, or 413) the name is what it refused. Never fall back to
    // invalid_code: that would spend a try on a code the server never checked.
    const refusedName = signup !== undefined && (r.status === 400 || r.status === 413);
    return { ok: false, error: refusedName ? "signup_required" : "network" };
  }
  return { ok: false, error: known, ...retryAfter(r.body) };
}

/** Browser-side leftovers a shared device must not hand to the next person (the last holds an order number). */
const SIGN_OUT_FORGETS = [
  CART_GUEST_STORAGE_KEY,
  // A literal, not an import of the orders code; api.test.ts pins it to `PAY_CONFIRMING_STORAGE_KEY`.
  "aarv-pay-confirming-v1",
] as const;

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Ends the session: a same-origin `POST /api/auth/logout` (204 clears the cookie). A 401 means
 * nobody was signed in, which is the state the shopper asked for, so it is `ok` too. On `ok` the
 * guest cart and the payment-confirming note in sessionStorage go with the session (a shared device must not keep them); the
 * server keeps a signed-in cart for the next sign-in. Never throws.
 */
export async function signOut(fetchImpl: Fetcher = fetch): Promise<"ok" | "failed"> {
  const { signal, clear } = timeoutSignal(REQUEST_TIMEOUT_MS);
  try {
    const res = await fetchImpl("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
      signal,
    });
    if (res.status !== 204 && res.status !== 401) return "failed";
  } catch {
    return "failed";
  } finally {
    clear();
  }
  try {
    for (const key of SIGN_OUT_FORGETS) sessionStorage.removeItem(key);
  } catch {
    // Storage may be blocked; the session is gone either way.
  }
  return "ok";
}
