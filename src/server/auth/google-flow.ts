import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { sanitizeNext } from "../../lib/next-url.ts";
import { requireEnv } from "../env.ts";

/** Holds the running attempt (state, nonce, PKCE verifier, next) between start and callback. */
export const GOOGLE_FLOW_COOKIE = "__Host-aarv_google";
/** Holds the token of a `google_signins` record while the customer finishes. */
export const GOOGLE_PENDING_COOKIE = "__Host-aarv_google_next";
export const GOOGLE_FLOW_MS = 600_000;

export const shortCookie = (name: string, value: string) =>
  `${name}=${value}; Path=/; Max-Age=${GOOGLE_FLOW_MS / 1000}; Secure; HttpOnly; SameSite=Lax`;
export const clearCookie = (name: string) =>
  `${name}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`;

const flowSchema = z.strictObject({
  state: z.string(),
  nonce: z.string(),
  verifier: z.string(),
  next: z.string(),
  expiresAt: z.number(),
});
export type GoogleFlow = z.infer<typeof flowSchema>;

const mac = (body: string) =>
  createHmac("sha256", requireEnv("OTP_PEPPER")).update(`google-flow:${body}`).digest();
const random = () => randomBytes(32).toString("base64url");

/** A new attempt and its cookie value, signed so its expiry holds on the server too. */
export function newGoogleFlow(
  next: string | null,
  now: Date,
): { flow: GoogleFlow; codeChallenge: string; sealed: string } {
  const flow: GoogleFlow = {
    state: random(),
    nonce: random(),
    verifier: random(),
    next: sanitizeNext(next),
    expiresAt: now.getTime() + GOOGLE_FLOW_MS,
  };
  const body = Buffer.from(JSON.stringify(flow)).toString("base64url");
  return {
    flow,
    codeChallenge: createHash("sha256").update(flow.verifier).digest("base64url"),
    sealed: `${body}.${mac(body).toString("base64url")}`,
  };
}

/** The attempt in the cookie, or null when it is missing, altered or over 10 minutes old. */
export function openGoogleFlow(sealed: string | null, now: Date): GoogleFlow | null {
  const [body = "", signature = ""] = (sealed ?? "").split(".");
  const [expected, given] = [mac(body), Buffer.from(signature, "base64url")];
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const flow = flowSchema.parse(JSON.parse(Buffer.from(body, "base64url").toString("utf8")));
  // Checked again on the way out: the result is where the browser is sent.
  return flow.expiresAt > now.getTime() ? { ...flow, next: sanitizeNext(flow.next) } : null;
}

/** Constant-time: hashing first makes the lengths equal. */
export function sameState(a: string, b: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
}
