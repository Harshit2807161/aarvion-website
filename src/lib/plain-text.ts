import { z } from "zod";
import { NOT_PLAIN_TEXT } from "./plain-text-rule.ts";

/**
 * Plain text: trimmed, `min` to `max` characters, and no Unicode control, format, line or
 * paragraph separator, surrogate or private-use character. Pure (zod only), so the server's
 * schemas and the browser's checks share one rule: a client that tests a note with this cannot
 * disagree with the route that parses it.
 */
export function plainText(min: number, max: number) {
  return z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((s) => !NOT_PLAIN_TEXT.test(s));
}
