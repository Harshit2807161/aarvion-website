/**
 * What the checkout's new-address form accepts, mirroring the server's `AddressInput`
 * (`src/server/account/addresses.ts`): the same limits and the same plain-text and name rules, so a
 * customer is told before the request. The server stays the authority. Messages are
 * `CHECKOUT_COPY.address`: the prototype's where it had one. Pure: no React.
 */
import { MOBILE_RE, normMobile } from "@/components/auth/phone";
import { INDIAN_STATES } from "@/lib/india-states";
import type { AddressInput } from "@/server/account/addresses";
import { CHECKOUT_COPY } from "./checkout-copy";

const C = CHECKOUT_COPY.address;

export type Field =
  "name" | "mobile" | "line1" | "line2" | "landmark" | "pincode" | "city" | "state";
export type Values = Record<Field, string>;
export type Errors = Partial<Record<Field, string>>;

/** The order the fields appear in, which is the order of the summary. */
export const ORDER: Field[] = [
  "name",
  "mobile",
  "line1",
  "line2",
  "landmark",
  "pincode",
  "city",
  "state",
];
export const EMPTY: Values = Object.fromEntries(ORDER.map((f) => [f, ""])) as Values;

const NO_HIDDEN =
  /^(?:[^\p{C}\p{Default_Ignorable_Code_Point}]|(?<=[\p{L}\p{M}])[\u200C\u200D](?=[\p{L}\p{M}]))*$/u;
const NO_CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}]/u;

/** Plain text of at most `max` characters; `required` says what an empty value means. */
function plain(v: string, max: number, required: string | null): string | undefined {
  if (v === "") return required ?? undefined;
  if (v.length > max) return C.tooLong(max);
  return NO_CONTROL.test(v) ? C.badChars : undefined;
}

export function checkAddressField(field: Field, raw: string): string | undefined {
  const v = raw.trim();
  switch (field) {
    case "name":
      if (v === "") return C.required.name;
      if (v.length > 80) return C.tooLong(80);
      if (v.length < 2 || !/\p{L}/u.test(v)) return C.invalidName;
      return NO_HIDDEN.test(v) ? undefined : C.badChars;
    case "mobile":
      if (v === "") return C.required.mobile;
      return MOBILE_RE.test(normMobile(v)) ? undefined : C.invalidMobile;
    case "line1":
    case "line2":
    case "city":
      return plain(v, field === "city" ? 60 : 120, C.required[field]);
    case "landmark":
      return plain(v, 80, null);
    case "pincode":
      if (v === "") return C.required.pincode;
      if (/^[1-9]\d{5}$/.test(v)) return undefined;
      return /^\d{6}$/.test(v) ? C.pincodeZero : C.invalidPincode;
    case "state":
      return (INDIAN_STATES as readonly string[]).includes(v) ? undefined : C.required.state;
  }
}

/** What the form holds as the server's input, or the error of each invalid field. */
export function readAddress(
  values: Values,
  makeDefault: boolean,
): { input: AddressInput } | { errors: Errors } {
  const errors: Errors = {};
  for (const f of ORDER) {
    const e = checkAddressField(f, values[f]);
    if (e) errors[f] = e;
  }
  if (Object.keys(errors).length > 0) return { errors };
  const t = (f: Field) => values[f].trim();
  const landmark = t("landmark");
  return {
    input: {
      name: t("name"),
      mobile: normMobile(t("mobile")),
      line1: t("line1"),
      line2: t("line2"),
      ...(landmark ? { landmark } : {}),
      pincode: t("pincode"),
      city: t("city"),
      state: t("state") as AddressInput["state"],
      makeDefault,
    },
  };
}
