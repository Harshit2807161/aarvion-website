/**
 * What a bulk-order enquiry accepts (B1): the one schema the route parses with. The page mirrors it
 * without Zod (`src/components/enquiry/enquiry-input.ts`, pinned to it by its test), because the
 * store's client code must not build a Zod object schema (`zod-store-guard.test.ts`).
 *
 * A buyer's own words, so the claims screen does not apply; the request is plain text with line
 * breaks allowed. Server only at run time; no DB, no clock.
 */
import { z } from "zod";
import { PersonName } from "../auth/login.ts";

export const ENQUIRY_LIMITS = {
  nameMin: 2,
  nameMax: 80,
  requestMin: 10,
  requestMax: 2000,
} as const;

/** Per client IP (`ipBucket`), every post counts, the honeypot's included. */
export const ENQUIRY_IP_LIMIT = { limit: 5, windowMs: 3_600_000 } as const;
/** Per phone number, counted only for posts that would be stored. */
export const ENQUIRY_PHONE_LIMIT = { limit: 3, windowMs: 86_400_000 } as const;

/** Per email, counted like the phone's, so nobody floods a shopper's export or inbox. */
export const ENQUIRY_EMAIL_LIMIT = { limit: 3, windowMs: 86_400_000 } as const;

/** Control, format, separator, surrogate and private-use characters, line feed excepted. */
const HIDDEN_BUT_LF = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}]/u;

/** `plainText` with line breaks: CRLF and CR become LF, then trimmed, `min` to `max` characters. */
export function plainTextLines(min: number, max: number) {
  return z
    .string()
    .transform((s) => s.replace(/\r\n?/g, "\n").trim())
    .pipe(
      z
        .string()
        .min(min)
        .max(max)
        .refine((s) => !HIDDEN_BUT_LF.test(s.replaceAll("\n", ""))),
    );
}

/** An Indian mobile, ten digits starting 6-9, `+91` optional; stored as `+91` and the ten digits. */
const IndianMobile = z
  .string()
  .transform((s) => s.trim().replace(/[\s-]/g, ""))
  .pipe(z.string().regex(/^(?:\+91)?[6-9]\d{9}$/))
  .transform((s) => `+91${s.slice(-10)}`);

const Email = z
  .string()
  .transform((s) => s.trim().toLowerCase())
  .pipe(z.email().max(254));

export const BulkEnquiryInput = z.strictObject({
  name: PersonName,
  phone: IndianMobile,
  email: Email,
  request: plainTextLines(ENQUIRY_LIMITS.requestMin, ENQUIRY_LIMITS.requestMax),
  /** The product page the buyer came from (`?product=`), when there was one. */
  productSlug: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .max(80)
    .optional(),
  /** The honeypot: hidden from people, so anything in it marks a bot. */
  website: z.string().max(500).optional(),
});
export type BulkEnquiryInput = z.infer<typeof BulkEnquiryInput>;
/** What the page sends (before the server normalises it). */
export type BulkEnquiryBody = z.input<typeof BulkEnquiryInput>;
