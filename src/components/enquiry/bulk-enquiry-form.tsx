"use client";

/**
 * The bulk-order enquiry form (B1) on /bulk-orders. What it accepts is `enquiry-input.ts` (the
 * route's schema, mirrored); the server stays the authority and a refusal is said in words.
 *
 * Rules, as the address form's (each pinned by bulk-enquiry-form.test.tsx):
 * - Two or more invalid fields on a submit show one `ErrorSummary` that takes focus, and the
 *   fields drop their own `role="alert"`; a single invalid field keeps its alert and takes focus.
 * - A field that shows an error is checked again as it changes; none is scolded before a submit.
 * - A refusal from the server is a note that takes focus. Success replaces the form with a
 *   message whose heading takes focus.
 * - The `website` field is the honeypot: hidden from people and assistive tech, sent as typed.
 */
import Link from "next/link";
import { type FormEvent, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/base/button.client";
import { Icon } from "@/components/base/icon";
import { ErrorSummary } from "@/components/form/error-summary";
import { TextField } from "@/components/form/text-field";
import { ROUTES } from "@/config/routes";
import { cx } from "@/lib/cx";
import { fetchSessionContact, postEnquiry } from "./enquiry-api";
import { ENQUIRY_COPY as C } from "./enquiry-copy";
import {
  EMPTY,
  type Errors,
  type Field,
  ORDER,
  type Values,
  checkEnquiryField,
  readEnquiry,
} from "./enquiry-input";

const ID: Record<Field, string> = {
  name: "bo-name",
  phone: "bo-phone",
  email: "bo-email",
  request: "bo-request",
};

/** Nothing to subscribe to: the snapshot only tells the server render (false) from the client. */
const NO_SUBSCRIBE = () => () => {};

/** A 400 that names a field. */
const FIELD_REFUSALS: Record<string, Field> = {
  invalid_name: "name",
  invalid_phone: "phone",
  invalid_email: "email",
  invalid_request_text: "request",
};

function refusal(error: string, retryAfterSec?: number): string {
  if (error === "rate_limited") return C.rateLimited(retryAfterSec);
  if (error === "invalid_request") return C.rejected;
  return C.failed;
}

export function BulkEnquiryForm({ product }: { product?: { slug: string; name: string } }) {
  const request = product ? C.productLine(product.name) : "";
  const [start, setStart] = useState(request);
  const [values, setValues] = useState<Values>({ ...EMPTY, request });
  const [errors, setErrors] = useState<Errors>({});
  const [summary, setSummary] = useState(false);
  const [focusKey, setFocusKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  // The product arrives late (an untouched request follows it) or changes (it always does).
  if (start !== request) {
    setStart(request);
    setSent(false);
    setValues((v) => ((start && request) || v.request === start ? { ...v, request } : v));
  }
  // Send stays disabled in the prerendered HTML: a click before hydration would submit the form
  // natively and drop what was typed.
  const ready = useSyncExternalStore(
    NO_SUBSCRIBE,
    () => true,
    () => false,
  );
  const failureRef = useRef<HTMLParagraphElement>(null);
  const sentRef = useRef<HTMLHeadingElement>(null);
  const honeypot = useRef<HTMLInputElement>(null);

  // Fields the buyer has used, even if cleared again: the account's details never go in them.
  const touched = useRef(new Set<Field>());
  // Signed in: start with the account's name, mobile and email (still editable).
  useEffect(() => {
    let live = true;
    // Text typed before hydration is in the inputs but not in state: take it in first, or the next
    // render would put the state's empty value back over it.
    const typed: Partial<Values> = {};
    for (const f of ORDER) {
      const el = document.getElementById(ID[f]) as HTMLInputElement | HTMLTextAreaElement | null;
      if (!el || el.value === el.defaultValue) continue;
      typed[f] = el.value;
      touched.current.add(f);
    }
    queueMicrotask(() => setValues((v) => ({ ...v, ...typed })));
    void fetchSessionContact().then((c) => {
      if (!live || !c) return;
      const fill: Partial<Values> = {};
      for (const f of ["name", "phone", "email"] as const)
        if (!touched.current.has(f)) fill[f] = c[f];
      setValues((v) => ({ ...v, ...fill }));
    });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (failure) failureRef.current?.focus();
  }, [failure]);
  useEffect(() => {
    if (sent) sentRef.current?.focus();
  }, [sent]);

  const change = (field: Field, value: string) => {
    touched.current.add(field);
    setValues((v) => ({ ...v, [field]: value }));
    if (errors[field]) setErrors((e) => ({ ...e, [field]: checkEnquiryField(field, value) }));
  };

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    if (busy) return;
    setFailure(null);
    const read = readEnquiry(values, product?.slug);
    if ("errors" in read) {
      const bad = ORDER.filter((f) => read.errors[f]);
      setErrors(read.errors);
      setSummary(bad.length > 1);
      setFocusKey((k) => k + 1);
      if (bad.length === 1) document.getElementById(ID[bad[0]!])?.focus();
      return;
    }
    setErrors({});
    setSummary(false);
    setBusy(true);
    const res = await postEnquiry({ ...read.body, website: honeypot.current?.value ?? "" });
    setBusy(false);
    if (res.ok) return setSent(true);
    const named = FIELD_REFUSALS[res.error];
    if (named) {
      // The page's own words when its check now finds the reason (the rules changed under it),
      // else neutral words: the server's reason is not sent, so the page must not guess one.
      const words = checkEnquiryField(named, values[named]) ?? C.refusedField[named];
      setErrors({ [named]: words });
      setFocusKey((k) => k + 1);
      document.getElementById(ID[named])?.focus();
      return;
    }
    setFailure(refusal(res.error, res.retryAfterSec));
  };

  if (sent) {
    return (
      <section className="form" aria-labelledby="bo-sent">
        <h2 id="bo-sent" className="h-section" ref={sentRef} tabIndex={-1}>
          {C.sentTitle}
        </h2>
        <p>{C.sentBody}</p>
        <p>
          <Link className="link" href={ROUTES.home}>
            {C.backToShop}
          </Link>
        </p>
      </section>
    );
  }

  const alert = !summary;
  const summaryErrors = summary
    ? ORDER.filter((f) => errors[f]).map((f) => ({ id: ID[f], message: errors[f]! }))
    : [];
  return (
    <form className="form" noValidate onSubmit={submit} aria-describedby="bo-intro">
      <p id="bo-intro">{C.intro}</p>
      <ErrorSummary errors={summaryErrors} focusKey={focusKey} />
      <div className="form-grid">
        <TextField
          id={ID.name}
          label={C.labels.name}
          autoComplete="name"
          value={values.name}
          error={errors.name}
          errorAlert={alert}
          onChange={(e) => change("name", e.target.value)}
        />
        <TextField
          id={ID.phone}
          label={C.labels.phone}
          hint={C.hints.phone}
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          value={values.phone}
          error={errors.phone}
          errorAlert={alert}
          onChange={(e) => change("phone", e.target.value)}
        />
        <div className="span-2">
          <TextField
            id={ID.email}
            label={C.labels.email}
            type="email"
            autoComplete="email"
            value={values.email}
            error={errors.email}
            errorAlert={alert}
            onChange={(e) => change("email", e.target.value)}
          />
        </div>
        <div className={cx("field", "span-2", errors.request && "is-invalid")}>
          <label className="label" htmlFor={ID.request}>
            {C.labels.request}
          </label>
          <textarea
            className="field-box textarea"
            id={ID.request}
            rows={6}
            value={values.request}
            aria-describedby={cx(`${ID.request}-hint`, errors.request && `${ID.request}-err`)}
            aria-invalid={errors.request ? true : undefined}
            onChange={(e) => change("request", e.target.value)}
          />
          <p className="hint" id={`${ID.request}-hint`}>
            {C.hints.request}
          </p>
          {errors.request ? (
            <p className="field-err" id={`${ID.request}-err`} role={alert ? "alert" : undefined}>
              <Icon name="alert" size={18} />
              {errors.request}
            </p>
          ) : null}
        </div>
      </div>
      <div hidden>
        <label htmlFor="bo-website">Website</label>
        <input id="bo-website" name="website" ref={honeypot} tabIndex={-1} autoComplete="off" />
      </div>
      {failure ? (
        <p className="note note--bad" role="alert" tabIndex={-1} ref={failureRef}>
          <Icon name="alert" size={22} />
          <span>{failure}</span>
        </p>
      ) : null}
      <div>
        {/* Enabled at hydration: at once, not through the colour fade, whose middle is unreadable. */}
        <Button
          type="submit"
          variant="forest"
          className="transition-transform"
          disabled={!ready}
          busy={busy ? C.sending : false}
        >
          {C.submit}
        </Button>
      </div>
      <p className="hint">
        {C.notice} <Link href={ROUTES.legal.privacy}>{C.privacyLink}</Link>.
      </p>
    </form>
  );
}
