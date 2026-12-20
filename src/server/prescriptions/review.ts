import { z } from "zod";
import { PersonName } from "../auth/login.ts";
import type { StaffRole } from "../auth/roles.ts";
import {
  addCalendarMonthsIst,
  isRxValidOn,
  istDay,
  istMidnight,
  rxEnd,
  RX_VALIDITY_MONTHS,
} from "./validity.ts";

// Pure: no I/O, no clock (callers pass `at`), and runtime imports only of the PersonName schema
// (auth/login) and validity.ts (a client may still `import type` the view types). Writes and audit rows
// belong to the service (R4); nothing here logs, and no patient data leaves a return value.

export const RX_STATUSES = ["pending", "approved", "rejected"] as const;
export type RxStatus = (typeof RX_STATUSES)[number];

export const RX_REJECT_REASONS = [
  "unreadable",
  "outdated",
  "incomplete",
  "patient_mismatch",
  "not_prescription",
  "other",
] as const;
export type RxRejectReason = (typeof RX_REJECT_REASONS)[number];

/** What the customer ticks when uploading. Bump the version when the text changes. */
export const RX_DECLARATION_VERSION = "2026-11-27";
export const RX_DECLARATION_TEXT =
  "This is a valid prescription from a registered doctor, written for the patient named above.";

/**
 * Who decided: the staff user id, the name staff screens showed for them, their role and their
 * pharmacist registration number, as they were at the decision (a later profile edit does not
 * rewrite them). The number is null for an admin who has none; `byRole` is absent on a decision
 * recorded before it was stored (2026-12-19).
 */
type RxReviewer = {
  by: string;
  byName: string;
  byRole?: StaffRole;
  pharmacistRegNo: string | null;
};

export type RxReview =
  | (RxReviewer & {
      kind: "approved";
      /** The reviewer confirmed the approval's attestation (always true on an approval). */
      attested: true;
      at: Date;
      doctorName: string;
      doctorRegNo: string;
    })
  | (RxReviewer & {
      kind: "rejected";
      at: Date;
      reason: RxRejectReason;
      note: string | null;
      revoked: boolean;
    });

const YMD = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const RxApproveInput = z.strictObject({
  doctorName: PersonName,
  doctorRegNo: z
    .string()
    .trim()
    .min(3)
    .max(32)
    .regex(/^[A-Za-z0-9./ -]+$/),
  rxDate: YMD,
  /** The last day the Rx may be used (inclusive); absent means the six month cap. */
  validUntil: YMD.optional(),
});
export type RxApproveInput = z.infer<typeof RxApproveInput>;

/** `other` says nothing by itself, so it needs the note. */
export const RxRejectInput = z
  .strictObject({
    reason: z.enum(RX_REJECT_REASONS),
    note: z.string().trim().min(1).max(500).optional(),
  })
  .refine((v) => v.reason !== "other" || v.note !== undefined, { path: ["note"] });
export type RxRejectInput = z.infer<typeof RxRejectInput>;

/**
 * The fields a review writes on the prescription document. An approval sets both dates (the
 * stored `validUntil` is never null); a rejection or revoke sets neither, so a `$set` of it
 * leaves an approved Rx's dates as they were, "kept for the record". The `?: never` fields make
 * a reject set that carries dates, or an approve set without them, a compile error.
 */
export type RxReviewSet =
  | {
      status: "approved";
      review: Extract<RxReview, { kind: "approved" }>;
      rxDate: Date;
      validUntil: Date;
    }
  | {
      status: "rejected";
      review: Extract<RxReview, { kind: "rejected" }>;
      rxDate?: never;
      validUntil?: never;
    };

export type RxReviewError =
  | "not_pending"
  | "final"
  | "invalid_transition"
  | "rx_date_in_future"
  | "rx_outdated"
  | "valid_until_out_of_range"
  | "invalid_date"
  | "attestation_required";

export type RxReviewAction =
  { type: "approve"; input: RxApproveInput } | { type: "reject"; input: RxRejectInput };

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A staff decision as a state change. Approve only from `pending`; reject from
 * `pending` or from `approved` (a revoke, `revoked: true`, which keeps `rxDate` and
 * `validUntil` for the record); `rejected` is final. The caller applies `set` with a
 * conditional update on `{ _id, status: from }`.
 *
 * An approval needs `ctx.attested` (the reviewer ticked the attestation), checked after the
 * status: `attestation_required`. Both kinds record the reviewer (`by`, `byName`,
 * `byRole`, `pharmacistRegNo`); an approval also records `attested: true`.
 *
 * Approve rules, all on IST days: `rxDate` is not after today; `at` is before rxDate + 6
 * calendar months; the stored `validUntil` is the instant after the last valid day (so a day
 * entry is inclusive), must be after `rxDate` and not past the six month cap, and defaults to
 * the cap.
 */
export function reviewRx(
  rx: { status: RxStatus },
  action: RxReviewAction,
  ctx: { at: Date; attested?: true } & Required<RxReviewer>,
): { ok: true; from: RxStatus; set: RxReviewSet } | { ok: false; error: RxReviewError } {
  const who: RxReviewer = {
    by: ctx.by,
    byName: ctx.byName,
    byRole: ctx.byRole,
    pharmacistRegNo: ctx.pharmacistRegNo,
  };
  if (rx.status === "rejected") return { ok: false, error: "final" };
  // Fail closed on a status this module does not know (corrupt data): never a `from` to match.
  if (rx.status !== "pending" && rx.status !== "approved") {
    return { ok: false, error: "invalid_transition" };
  }

  if (action.type === "reject") {
    const { reason, note } = action.input;
    return {
      ok: true,
      from: rx.status,
      set: {
        status: "rejected",
        review: {
          kind: "rejected",
          ...who,
          at: ctx.at,
          reason,
          note: note ?? null,
          revoked: rx.status === "approved",
        },
      },
    };
  }

  if (rx.status !== "pending") return { ok: false, error: "not_pending" };
  if (ctx.attested !== true) return { ok: false, error: "attestation_required" };
  const { doctorName, doctorRegNo, rxDate: rxDay, validUntil: lastDay } = action.input;

  let rxDate: Date;
  let end: Date | null = null;
  try {
    rxDate = istMidnight(rxDay);
    if (lastDay !== undefined) end = new Date(istMidnight(lastDay).getTime() + DAY_MS); // IST has no DST
  } catch (e) {
    if (e instanceof RangeError) return { ok: false, error: "invalid_date" };
    throw e;
  }
  if (rxDay > istDay(ctx.at)) return { ok: false, error: "rx_date_in_future" };
  const cap = addCalendarMonthsIst(rxDate, RX_VALIDITY_MONTHS);
  if (ctx.at.getTime() >= cap.getTime()) return { ok: false, error: "rx_outdated" };
  // A valid-until already past would approve an Rx that is expired on arrival.
  const earliest = Math.max(rxDate.getTime(), ctx.at.getTime());
  if (end !== null && (end.getTime() <= earliest || end.getTime() > cap.getTime())) {
    return { ok: false, error: "valid_until_out_of_range" };
  }
  return {
    ok: true,
    from: "pending",
    set: {
      status: "approved",
      review: {
        kind: "approved",
        ...who,
        attested: true,
        at: ctx.at,
        doctorName,
        doctorRegNo,
      },
      rxDate,
      validUntil: end ?? cap,
    },
  };
}

/** One row of the customer's prescription list. Dates are plain IST days, never instants. */
export type RxListItem = {
  id: string;
  patientName: string;
  kind: "image" | "pdf";
  pages: number;
  /** ISO instant. */
  uploadedAt: string;
  status: "under_review" | "approved" | "expired" | "rejected";
  /** The last IST day an approved Rx can be used. */
  validUntilDay: string | null;
  /** The first IST day an expired Rx could no longer be used. */
  expiredOnDay: string | null;
  rejection: { reason: RxRejectReason; note: string | null } | null;
};

/** What `rxView` reads; the stored prescription document (R4's `RxDoc`) satisfies it. */
export type RxViewSource = {
  _id: { toHexString(): string };
  patientName: string;
  file: { kind: "image" | "pdf"; pages: number };
  status: RxStatus;
  review: RxReview | null;
  rxDate: Date | null;
  validUntil: Date | null;
  createdAt: Date;
};

/** The list view of a prescription at `now`: an approved Rx past its end shows as expired. */
export function rxView(doc: RxViewSource, now: Date): RxListItem {
  const item: RxListItem = {
    id: doc._id.toHexString(),
    patientName: doc.patientName,
    kind: doc.file.kind,
    pages: doc.file.pages,
    uploadedAt: doc.createdAt.toISOString(),
    status: "under_review",
    validUntilDay: null,
    expiredOnDay: null,
    rejection: null,
  };
  if (doc.status === "rejected") {
    const r = doc.review;
    return {
      ...item,
      status: "rejected",
      rejection: r?.kind === "rejected" ? { reason: r.reason, note: r.note } : null,
    };
  }
  if (doc.status === "approved") {
    const end = rxEnd(doc);
    if (isRxValidOn(doc, now) && end) {
      return { ...item, status: "approved", validUntilDay: istDay(new Date(end.getTime() - 1)) };
    }
    return { ...item, status: "expired", expiredOnDay: end ? istDay(end) : null };
  }
  return item;
}
