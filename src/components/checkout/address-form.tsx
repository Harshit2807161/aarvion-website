"use client";

/**
 * The new-address form of the checkout's address step (`form#co-form`). What it accepts is
 * `address-input.ts` (the server's `AddressInput` limits, mirrored); the server stays the authority
 * and a refusal it still makes is said in words.
 *
 * Rules kept here, each pinned by address-form.test.tsx:
 * - Two or more invalid fields on a submit show one `ErrorSummary` that takes focus, and the fields
 *   drop their own `role="alert"`; a single invalid field keeps its alert and takes focus itself.
 *   No other live region is added: a server refusal is shown in the form and spoken by `announce()`.
 * - Once a submit has shown the summary, the fields keep `errorAlert` off until the next submit,
 *   so the last field being corrected does not start announcing itself.
 * - A refusal from the server is written in a note that takes focus. A full address book
 *   (`address_limit`) also calls `onLimit`, so the page can re-read the list (the customer may have
 *   saved the tenth address elsewhere) without unmounting this form: what was typed stays.
 * - A field that shows an error is checked again as it changes, so the message goes as soon as the
 *   value is right; a field is not scolded before the first submit.
 * - The mobile number is normalised like the login's (`normMobile`: +91, spaces, a leading 0) and
 *   sent as ten digits; the pincode field takes digits only, six at most.
 *
 * The account's addresses page (P8, ruling R8) reuses the form to add and to edit. Every prop it
 * needs is optional and defaults to the checkout's behaviour, so the checkout is unchanged:
 * `initial` (the address being edited), `title`, `focusTitle`, `submitLabel`, `submit` (the save
 * call: a PUT for an edit), `announceSaved` (the page says "Address saved" in its own toast) and
 * `onRefused` (the page may take a refusal, such as a 404 or a sign-out, and say it itself).
 */
import Link from "next/link";
import { type ChangeEvent, type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/base/button.client";
import { Icon } from "@/components/base/icon";
import { announce } from "@/components/feedback/live-region";
import { Checkbox } from "@/components/form/checkbox";
import { ErrorSummary } from "@/components/form/error-summary";
import { SelectField } from "@/components/form/select-field";
import { TextField } from "@/components/form/text-field";
import { STATES, UNION_TERRITORIES } from "@/lib/india-states";
import { normMobile } from "@/components/auth/phone";
import type { AddressInput, AddressView } from "@/server/account/addresses";
import {
  type Errors,
  type Field,
  ORDER,
  EMPTY,
  type Values,
  checkAddressField,
  readAddress,
} from "./address-input";
import { addAddress } from "./checkout-api";
import { CHECKOUT_COPY } from "./checkout-copy";
import { LOGIN_HREF } from "./login-href";

const C = CHECKOUT_COPY.address;

const ID: Record<Field, string> = {
  name: "co-name",
  mobile: "co-mobile",
  line1: "co-line1",
  line2: "co-line2",
  landmark: "co-landmark",
  pincode: "co-pin",
  city: "co-city",
  state: "co-state",
};
/** The sentence for a refused save. */
function refusal(error: string, retryAfterSec?: number): string {
  if (error === "address_limit") return C.limit;
  if (error === "rate_limited") return C.rateLimited(retryAfterSec);
  if (error === "unauthenticated") return C.signedOut;
  if (error === "invalid_request") return C.rejected;
  if (error === "forbidden") return C.forbidden;
  return C.failed;
}

export type Added = { address: AddressView; addresses: AddressView[] };
/** What a save call answers: the stored address and the whole book, or a refusal. */
export type AddressResult =
  | ({ ok: true } & Added)
  | { ok: false; error: string; retryAfterSec?: number };

/** The form's fields for an address that is being edited. */
function valuesOf(a: AddressView): Values {
  return {
    name: a.name,
    mobile: a.mobile,
    line1: a.line1,
    line2: a.line2,
    landmark: a.landmark ?? "",
    pincode: a.pincode,
    city: a.city,
    state: a.state,
  };
}

export function AddressForm({
  onSaved,
  onCancel,
  onLimit,
  initial,
  title = C.formTitle,
  focusTitle = false,
  submitLabel = C.save,
  submit: save = addAddress,
  announceSaved = true,
  onRefused,
}: {
  onSaved(r: Added): void;
  onCancel(): void;
  /** The server says the book is full: re-read the list. */
  onLimit(): void;
  /** The address being edited: the fields start from it, and the default box from its flag. */
  initial?: AddressView;
  title?: string;
  /** Move focus to the title when the form opens (the title takes `tabindex="-1"` either way). */
  focusTitle?: boolean;
  submitLabel?: string;
  /** The save call; the checkout's `addAddress` unless given. */
  submit?: (input: AddressInput) => Promise<AddressResult>;
  /** Say "Address saved." in the live region; a page that toasts its own sentence turns it off. */
  announceSaved?: boolean;
  /** Called with a refusal's code first; `true` means the page took it: no note, no announcement. */
  onRefused?: (error: string) => boolean;
}) {
  const [values, setValues] = useState<Values>(() => (initial ? valuesOf(initial) : EMPTY));
  const [makeDefault, setMakeDefault] = useState(initial?.isDefault ?? false);
  const [errors, setErrors] = useState<Errors>({});
  const [submits, setSubmits] = useState(0);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<{ message: string; signedOut: boolean } | null>(null);
  const [summary, setSummary] = useState(false);
  const sending = useRef(false);
  const note = useRef<HTMLParagraphElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const shown = ORDER.filter((f) => errors[f]);
  useEffect(() => {
    if (focusTitle) heading.current?.focus();
  }, [focusTitle]);
  // A refusal takes focus once its note is on screen.
  useEffect(() => {
    if (refused) note.current?.focus();
  }, [refused]);

  const set = (f: Field, value: string) => {
    setValues((v) => ({ ...v, [f]: value }));
    if (errors[f]) setErrors((e) => ({ ...e, [f]: checkAddressField(f, value) }));
  };
  const on =
    (f: Field) =>
    (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      set(f, f === "pincode" ? e.target.value.replace(/\D/g, "").slice(0, 6) : e.target.value);
  const common = (f: Field) => ({
    id: ID[f],
    name: f,
    value: values[f],
    error: errors[f],
    errorAlert: !summary,
    onChange: on(f),
  });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (sending.current) return;
    setSubmits((n) => n + 1);
    const r = readAddress(values, makeDefault);
    if ("errors" in r) {
      setErrors(r.errors);
      const bad = ORDER.filter((f) => r.errors[f]);
      setSummary(bad.length >= 2);
      if (bad.length === 1) document.getElementById(ID[bad[0]!])?.focus();
      return;
    }
    setErrors({});
    setSummary(false);
    setRefused(null);
    sending.current = true;
    setBusy(true);
    const res = await save(r.input);
    sending.current = false;
    setBusy(false);
    if (res.ok) {
      if (announceSaved) announce(C.saved);
      onSaved({ address: res.address, addresses: res.addresses });
      return;
    }
    if (onRefused?.(res.error)) return;
    const message = refusal(res.error, res.retryAfterSec);
    if (res.error === "address_limit") onLimit();
    setRefused({ message, signedOut: res.error === "unauthenticated" });
    announce(message);
  }

  return (
    <form className="addr-form" id="co-form" noValidate onSubmit={submit}>
      <h3 className="h-sub" tabIndex={-1} ref={heading}>
        {title}
      </h3>
      <ErrorSummary
        errors={summary ? shown.map((f) => ({ id: ID[f], message: errors[f]! })) : []}
        focusKey={submits}
      />
      <div className="form-grid">
        <TextField {...common("name")} label={C.label.name} autoComplete="name" />
        <TextField
          {...common("mobile")}
          label={C.label.mobile}
          prefix="+91"
          mono
          type="tel"
          inputMode="numeric"
          autoComplete="tel-national"
          onBlur={() => set("mobile", normMobile(values.mobile))}
        />
        <div className="span-2">
          <TextField {...common("line1")} label={C.label.line1} autoComplete="address-line1" />
        </div>
        <div className="span-2">
          <TextField {...common("line2")} label={C.label.line2} autoComplete="address-line2" />
        </div>
        <TextField {...common("landmark")} label={C.label.landmark} />
        <TextField
          {...common("pincode")}
          label={C.label.pincode}
          hint={C.pincodeHint}
          mono
          inputMode="numeric"
          autoComplete="postal-code"
        />
        <TextField {...common("city")} label={C.label.city} autoComplete="address-level2" />
        <SelectField
          {...common("state")}
          label={C.label.state}
          autoComplete="address-level1"
        >
          <option value="">{C.choose}</option>
          <optgroup label={C.states}>
            {STATES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </optgroup>
          <optgroup label={C.territories}>
            {UNION_TERRITORIES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </optgroup>
        </SelectField>
        <div className="span-2">
          <Checkbox
            id="co-def"
            label={C.label.makeDefault}
            checked={makeDefault}
            onChange={(e) => setMakeDefault(e.target.checked)}
          />
        </div>
      </div>
      {refused ? (
        <p className="note note--bad" ref={note} tabIndex={-1}>
          <Icon name="alert" size={22} />
          <span>
            {refused.message}
            {refused.signedOut ? (
              <>
                {" "}
                <Link href={LOGIN_HREF}>{C.signIn}</Link>
              </>
            ) : null}
          </span>
        </p>
      ) : null}
      <div className="cstep-actions">
        <Button type="submit" variant="forest" busy={busy ? C.saving : false}>
          {submitLabel}
        </Button>
        <Button variant="quiet" onClick={onCancel}>
          {C.cancel}
        </Button>
      </div>
    </form>
  );
}
