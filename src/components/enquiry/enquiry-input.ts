/**
 * What the bulk-order form accepts, mirroring the route's `BulkEnquiryInput`
 * (`src/server/enquiries/rules.ts`) without Zod: the store's client code must not build a Zod
 * object schema (`zod-store-guard.test.ts`). `enquiry-input.test.ts` pins the two together; the
 * server stays the authority. Pure: no React.
 */
import { MOBILE_RE, normMobile } from "@/components/auth/phone";
import type { BulkEnquiryBody } from "@/server/enquiries/rules";
import { ENQUIRY_COPY as C } from "./enquiry-copy";

export type Field = "name" | "phone" | "email" | "request";
export type Values = Record<Field, string>;
export type Errors = Partial<Record<Field, string>>;

/** Form order, which is the error summary's order. */
export const ORDER: Field[] = ["name", "phone", "email", "request"];
export const EMPTY: Values = { name: "", phone: "", email: "", request: "" };

const NO_HIDDEN =
  /^(?:[^\p{C}\p{Default_Ignorable_Code_Point}]|(?<=[\p{L}\p{M}])[‌‍](?=[\p{L}\p{M}]))*$/u;
const HIDDEN_BUT_LF = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}]/u;
const REQUEST_MIN = 10;
const REQUEST_MAX = 2000;

/**
 * Zod 4's `z.email()` pattern (zod/v4/core/regexes.js `email`, zod 4.6), copied as a plain regex
 * because store client code must not load a Zod schema. The route lowercases and trims first, then
 * checks this and at most 254 characters; `enquiry-input.test.ts` pins page and server together
 * in both directions. Re-copy it if a Zod upgrade changes it (the test will fail).
 */
const ZOD_EMAIL =
  /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;

const lines = (s: string) => s.replace(/\r\n?/g, "\n").trim();

export function checkEnquiryField(field: Field, raw: string): string | undefined {
  switch (field) {
    case "name": {
      const v = raw.trim();
      if (v === "") return C.required.name;
      if (v.length > 80) return C.tooLong(80);
      if (v.length < 2 || !/\p{L}/u.test(v)) return C.invalidName;
      return NO_HIDDEN.test(v) ? undefined : C.badChars;
    }
    case "phone":
      if (raw.trim() === "") return C.required.phone;
      return MOBILE_RE.test(normMobile(raw)) ? undefined : C.invalidPhone;
    case "email": {
      const v = raw.trim().toLowerCase();
      if (v === "") return C.required.email;
      return ZOD_EMAIL.test(v) && v.length <= 254 ? undefined : C.invalidEmail;
    }
    case "request": {
      const v = lines(raw);
      if (v === "") return C.required.request;
      if (v.length < REQUEST_MIN) return C.tooShort;
      if (v.length > REQUEST_MAX) return C.tooLong(REQUEST_MAX);
      return HIDDEN_BUT_LF.test(v.replaceAll("\n", "")) ? C.badChars : undefined;
    }
  }
}

/** The body to send, or every invalid field's message. The honeypot is sent empty. */
export function readEnquiry(
  values: Values,
  productSlug?: string,
): { body: BulkEnquiryBody } | { errors: Errors } {
  const errors: Errors = {};
  for (const f of ORDER) {
    const e = checkEnquiryField(f, values[f]);
    if (e) errors[f] = e;
  }
  if (Object.keys(errors).length > 0) return { errors };
  return {
    body: {
      name: values.name.trim(),
      phone: normMobile(values.phone),
      email: values.email.trim(),
      request: lines(values.request),
      ...(productSlug ? { productSlug } : {}),
      website: "",
    },
  };
}
