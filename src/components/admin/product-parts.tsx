"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { findStaffCopyClaims } from "@/lib/claims";
import { formatRupees } from "@/lib/format/rupees";
import { MAX_MRP_PAISE } from "@/server/admin/rules";
import { MIN_MRP_PAISE, readPack, saleUnit } from "@/server/catalogue/pricing";
import { ADMIN_COPY } from "./admin-copy";

const COPY = ADMIN_COPY.products;

/**
 * A modal side panel on the native `<dialog>`: the browser traps focus, makes the page behind it
 * inert and answers Escape with a `cancel` event, which asks the parent to close (never closes by
 * itself, so a panel with unsaved edits can ask first). The parent mounts and unmounts it.
 */
export function Panel({
  title,
  sub,
  onClose,
  foot,
  children,
}: {
  title: string;
  sub?: string;
  onClose: () => void;
  foot?: ReactNode;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) {
      d.showModal();
      d.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    }
    return () => d?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="pd-panel"
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="pd-head">
        <div>
          <h2 id={id}>{title}</h2>
          {sub && <p>{sub}</p>}
        </div>
        <button
          type="button"
          className="btn ghost icon-only"
          aria-label={COPY.close}
          onClick={onClose}
        >
          <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>
      <div className="pd-body">{children}</div>
      {foot && <div className="pd-foot">{foot}</div>}
    </dialog>
  );
}

/** A yes/no question over the page (and over a panel). "Go back" and Escape both answer no. */
export function Confirm({
  title,
  body,
  rows,
  ok,
  danger = false,
  back = COPY.goBack,
  onYes,
  onNo,
}: {
  title: string;
  body?: string;
  rows?: readonly (readonly [string, string])[];
  ok: string;
  danger?: boolean;
  back?: string;
  onYes: () => void;
  onNo: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="pd-dlg"
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        onNo();
      }}
    >
      <div className="pd-dlg-body">
        <h2 id={id}>{title}</h2>
        {body && <p>{body}</p>}
        {rows && (
          <dl className="pd-dlg-list">
            {rows.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      <div className="pd-dlg-foot">
        <button type="button" className="btn" onClick={onNo}>
          {back}
        </button>
        <button
          type="button"
          className={danger ? "btn danger solid" : "btn primary"}
          onClick={onYes}
        >
          {ok}
        </button>
      </div>
    </dialog>
  );
}

/**
 * Pasted text often carries no-break or thin spaces, which the server refuses (staff text may hold
 * no space but U+0020). They become a normal space, and the ends are trimmed, before the text is
 * checked or sent.
 */
export const tidy = (t: string) =>
  t.replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g, " ").trim();

export type MrpParse = { ok: true; paise: number } | { ok: false; error: string };

/** The MRP field's text (rupees, "₹" and commas allowed) to integer paise, or the words to show. */
export function parseMrp(input: string): MrpParse {
  const s = input.replace(/[₹,\s]/g, "");
  if (s === "") return { ok: false, error: COPY.errMrpEmpty };
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(s)) return { ok: false, error: COPY.errMrpNumber };
  const [rupees = "0", paise = ""] = s.split(".");
  const total = Number(rupees) * 100 + Number(paise.padEnd(2, "0"));
  if (total < MIN_MRP_PAISE) return { ok: false, error: COPY.errMrpLow };
  if (total > MAX_MRP_PAISE) return { ok: false, error: COPY.errMrpHigh };
  return { ok: true, paise: total };
}

/** One pack as sold at this MRP and label, or null while the label names a strip it cannot read. */
export const unitOf = (mrpPaise: number, packLabel: string) =>
  readPack(packLabel) ? saleUnit({ mrpPaise, packLabel }) : null;

/** The price of that pack in words, or that its label needs fixing. */
export const priceText = (mrpPaise: number, packLabel: string) => {
  const unit = unitOf(mrpPaise, packLabel);
  return unit ? formatRupees(unit.unitPaise) : COPY.packFix;
};

/** Paise as the MRP field shows it: "630", "404.50". */
export const mrpText = (paise: number) =>
  paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2);

/**
 * The words for a refused write. `res.error` is the server's code; an unknown code falls back on
 * the status (a 429 from the limiter has its own), then on the generic line.
 */
export function failureText(res: { status: number; error: string }): string {
  const errors: Record<string, string> = COPY.errors;
  return (
    (Object.hasOwn(errors, res.error) ? errors[res.error] : undefined) ??
    (res.status === 429 ? COPY.errors.rate_limited : undefined) ??
    (res.status === 403 ? COPY.errors.forbidden : undefined) ??
    (res.status === 0 ? COPY.errors.network : COPY.errors.other)
  );
}

export type ClaimField = keyof typeof COPY.fieldNames;

/**
 * Which text field made the server answer `claims_not_allowed`: the server screens with the same
 * list (`findStaffCopyClaims`), but names no field, so the screen asks the list again for each
 * field it sent. `field` is null when none matches (a list that changed since the page loaded).
 */
export function claimsFailure(sent: Partial<Record<ClaimField, readonly string[]>>): {
  field: ClaimField | null;
  text: string;
} {
  for (const [field, texts] of Object.entries(sent) as [ClaimField, readonly string[]][]) {
    const hit = findStaffCopyClaims(texts)[0];
    if (hit !== undefined) return { field, text: COPY.claims(COPY.fieldNames[field], hit) };
  }
  return { field: null, text: COPY.claimsUnknown };
}
