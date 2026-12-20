"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/base/button";
import { Checkbox } from "@/components/form/checkbox";
import { ErrorSummary, type SummaryError } from "@/components/form/error-summary";
import { TextField } from "@/components/form/text-field";
import { formatIstDay } from "@/components/rx/rx-page-copy";
import { formatRupees } from "@/lib/format/rupees";
import type { CascadeReport } from "@/server/admin/rx-review";
import type { RxStaffView } from "@/server/admin/rx-queue";
import type { RxRejectReason } from "@/server/prescriptions/review";
import { adminFetch } from "./admin-api";
import type { ViewerStatus } from "./rx-viewer";
import { ADMIN_COPY } from "./admin-copy";

const COPY = ADMIN_COPY.rx.review;
const NOTE_MAX = 500; // RxRejectInput.note

/** The decision route's 200 body. */
export type DecisionResult = {
  status: "approved" | "rejected";
  revoked: boolean;
  cascade: CascadeReport;
};

// ── Dates: plain "YYYY-MM-DD" days on the India calendar, which has no daylight saving ──────────

const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

/** `ymd` plus whole calendar months, the day clamped to the month's last (31 Aug + 6 = 28 Feb). */
function addMonths(ymd: string, months: number): string {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month = total % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(d, last))).toISOString().slice(0, 10);
}
const addDays = (ymd: string, n: number) =>
  new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** The last day an Rx dated `rxDate` can be used: the six month cap, inclusive (the server's rule). */
const lastDayOf = (rxDate: string) => addDays(addMonths(rxDate, 6), -1);

type ApproveValues = {
  doctorName: string;
  doctorRegNo: string;
  rxDate: string;
  validUntil: string;
  attested: boolean;
};

/** What the server would refuse (`RxApproveInput`, `reviewRx`), so a mistake costs no round trip. */
export function validateApprove(v: ApproveValues, today = todayIst()): SummaryError[] {
  const E = COPY.errors;
  const out: SummaryError[] = [];
  const name = v.doctorName.trim();
  if (name.length < 2 || name.length > 80 || !/\p{L}/u.test(name))
    out.push({ id: "rx-doctor", message: E.doctorName });
  const reg = v.doctorRegNo.trim();
  if (reg.length < 3 || reg.length > 32 || !/^[A-Za-z0-9./ -]+$/.test(reg))
    out.push({ id: "rx-docreg", message: E.doctorRegNo });
  if (!v.rxDate) out.push({ id: "rx-date", message: E.rxDateMissing });
  else if (v.rxDate > today) out.push({ id: "rx-date", message: E.rxDateFuture });
  else if (addMonths(v.rxDate, 6) <= today) out.push({ id: "rx-date", message: E.rxDateOld });
  else if (v.validUntil) {
    if (v.validUntil < v.rxDate || v.validUntil < today)
      out.push({ id: "rx-until", message: E.untilBefore });
    else if (v.validUntil > lastDayOf(v.rxDate))
      out.push({ id: "rx-until", message: E.untilAfter });
  }
  if (!v.attested) out.push({ id: "rx-attest", message: E.attest });
  return out;
}

// ── Sending ─────────────────────────────────────────────────────────────────────────────────────

/**
 * One in-flight decision at a time for the whole panel (Approve and Reject share it, so a second
 * click on the other tab cannot send a second decision); a 409 means someone else got there first
 * (`onStale`).
 */
function useDecision(rx: RxStaffView, onDecided: (r: DecisionResult) => void, onStale: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const flying = useRef(false);
  async function send(body: Record<string, unknown>) {
    if (flying.current) return;
    flying.current = true;
    setBusy(true);
    setError(null);
    // `from` is the status this screen shows: a stale screen can never revoke or re-decide.
    const res = await adminFetch<DecisionResult>(`/api/admin/prescriptions/${rx.id}/decision`, {
      method: "POST",
      body: { ...body, from: rx.status },
    });
    flying.current = false;
    setBusy(false);
    if (res.ok) return onDecided(res.data);
    // `decision_conflict` and `already_reviewed` are the same answer to the reviewer.
    if (res.status === 409) return onStale();
    setError(
      res.status === 429
        ? COPY.rateLimited
        : res.status === 503
          ? COPY.unconfirmed
          : res.status === 0 || res.status >= 500
            ? COPY.sendFailed
            : (COPY.refused[res.error] ?? COPY.invalid),
    );
  }
  return { busy, error, send };
}

type Sender = ReturnType<typeof useDecision>;
type Wiring = {
  rx: RxStaffView;
  send: Sender;
  /** The file could not be shown: approving is off (rejecting is not). */
  viewerStatus: ViewerStatus;
};

function ApproveForm({ send: sender, viewerStatus }: Wiring) {
  // Approving waits until the reviewer has been shown the file.
  const blocked = viewerStatus !== "ready";
  // Say so (politely, once) when Approve turns from waiting to available; never at first paint.
  const [wasBlocked, setWasBlocked] = useState(false);
  if (blocked && !wasBlocked) setWasBlocked(true);
  const [v, setV] = useState<ApproveValues>({
    doctorName: "",
    doctorRegNo: "",
    rxDate: "",
    validUntil: "",
    attested: false,
  });
  const [errors, setErrors] = useState<SummaryError[]>([]);
  const [tries, setTries] = useState(0);
  const { busy, error, send } = sender;
  const set = <K extends keyof ApproveValues>(k: K, value: ApproveValues[K]) =>
    setV((p) => ({ ...p, [k]: value }));
  const msg = (id: string) => errors.find((e) => e.id === id)?.message;

  const through = v.validUntil || (v.rxDate ? lastDayOf(v.rxDate) : "");
  return (
    <form
      noValidate
      className="decision-body"
      onSubmit={(e) => {
        e.preventDefault();
        if (blocked) return;
        const found = validateApprove(v);
        setErrors(found);
        setTries((n) => n + 1);
        if (found.length > 0) return;
        void send({
          decision: "approve",
          attested: true,
          doctorName: v.doctorName.trim(),
          doctorRegNo: v.doctorRegNo.trim(),
          rxDate: v.rxDate,
          ...(v.validUntil ? { validUntil: v.validUntil } : {}),
        });
      }}
    >
      <ErrorSummary errors={errors} focusKey={tries} />
      <div className="form-grid">
        <TextField
          id="rx-doctor"
          label={COPY.doctorName}
          autoComplete="off"
          value={v.doctorName}
          onChange={(e) => set("doctorName", e.target.value)}
          error={msg("rx-doctor")}
          errorAlert={false}
        />
        <TextField
          id="rx-docreg"
          label={COPY.doctorRegNo}
          autoComplete="off"
          mono
          value={v.doctorRegNo}
          onChange={(e) => set("doctorRegNo", e.target.value)}
          error={msg("rx-docreg")}
          errorAlert={false}
        />
        <TextField
          id="rx-date"
          type="date"
          label={COPY.rxDate}
          max={todayIst()}
          value={v.rxDate}
          onChange={(e) => set("rxDate", e.target.value)}
          error={msg("rx-date")}
          errorAlert={false}
        />
        <TextField
          id="rx-until"
          type="date"
          label={COPY.validUntil}
          hint={COPY.validUntilHint}
          value={v.validUntil}
          onChange={(e) => set("validUntil", e.target.value)}
          error={msg("rx-until")}
          errorAlert={false}
        />
        <p className="through full" aria-live="polite">
          {through ? COPY.validThrough(formatIstDay(through)) : ""}
        </p>
      </div>
      <Checkbox
        id="rx-attest"
        label={COPY.attest}
        checked={v.attested}
        onChange={(e) => set("attested", e.target.checked)}
        error={msg("rx-attest")}
        errorAlert={false}
      />
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <p className="sr-only" aria-live="polite">
        {!blocked && wasBlocked ? COPY.approveReady : ""}
      </p>
      {blocked && (
        <p className="notice" id="rx-approve-note">
          {viewerStatus === "failed" ? COPY.approveBlocked : COPY.approveWaiting}
        </p>
      )}
      <div className="decision-foot">
        <p className="consequence">{COPY.approveConsequence}</p>
        <Button
          variant="forest"
          className="primary"
          type="submit"
          disabled={blocked}
          aria-describedby={blocked ? "rx-approve-note" : undefined}
          busy={busy && COPY.busy}
        >
          {COPY.approve}
        </Button>
      </div>
    </form>
  );
}

const REASONS = Object.keys(COPY.reasons) as RxRejectReason[];

const takenOnline = (o: RxStaffView["orders"][number]) =>
  o.method === "prepaid" && (o.paymentStatus === "paid" || o.paymentStatus === "refund_pending");

/** What rejecting does to a linked order and its money, as the server said when the page loaded. */
function outcome(o: RxStaffView["orders"][number]): string {
  const A = COPY.ask;
  const paid = takenOnline(o);
  if (o.onReject === "hold") return A.hold(o.number, COPY.orderStatus[o.status], paid);
  if (o.onReject === null) return A.stays(o.number, COPY.orderStatus[o.status]);
  if (paid) return A.cancelRefund(o.number, formatRupees(o.payablePaise));
  return o.method === "prepaid" ? A.cancelUnpaid(o.number) : A.cancelCod(o.number);
}

/**
 * The reject form; for an approved Rx it is the revoke form (the heading and the button say so).
 * Its button asks first, naming each order and any refund; only the answer sends the decision.
 */
function RejectForm({ rx, send: sender }: Wiring) {
  const revoke = rx.status === "approved";
  const [reason, setReason] = useState<RxRejectReason | "">("");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<SummaryError[]>([]);
  const [tries, setTries] = useState(0);
  const { busy, error, send } = sender;
  const [asking, setAsking] = useState(false);
  const question = useRef<HTMLParagraphElement>(null);
  const open = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  // The pressed button is replaced: focus goes to the question, and back to the button on "Not now".
  useEffect(() => {
    if (asking) question.current?.focus();
    else if (asked.current) open.current?.focus();
    asked.current = asking;
  }, [asking]);
  const orders = rx.orders.filter((o) => o.status !== "cancelled");
  const group = useId();
  const reasonError = errors.find((e) => e.id === `rx-reason-${REASONS[0]}`)?.message;
  const noteError = errors.find((e) => e.id === "rx-note")?.message;
  const needsNote = reason === "other"; // `RxRejectInput` refuses it without one
  return (
    <form
      noValidate
      className="decision-body"
      onSubmit={(e) => {
        e.preventDefault();
        setTries((n) => n + 1);
        if (!reason) {
          setErrors([{ id: `rx-reason-${REASONS[0]}`, message: COPY.errors.reason }]);
          setAsking(false);
          return;
        }
        if (needsNote && !note.trim()) {
          setErrors([{ id: "rx-note", message: COPY.errors.note }]);
          setAsking(false);
          return;
        }
        setErrors([]);
        if (!asking) return setAsking(true);
        void send({ decision: "reject", reason, ...(note.trim() ? { note: note.trim() } : {}) });
      }}
    >
      {revoke && <h3 className="decision-sub">{COPY.revokeTitle}</h3>}
      <ErrorSummary errors={errors} focusKey={tries} />
      <fieldset className="reasons" aria-describedby={reasonError ? `${group}-err` : undefined}>
        <legend>{COPY.reasonLegend}</legend>
        {REASONS.map((r) => (
          <label key={r} className="check-row">
            <input
              type="radio"
              name={`${group}-reason`}
              id={`rx-reason-${r}`}
              checked={reason === r}
              onChange={() => setReason(r)}
            />
            <span>{COPY.reasons[r]}</span>
          </label>
        ))}
        {reasonError && (
          <p className="field-err" id={`${group}-err`}>
            {reasonError}
          </p>
        )}
      </fieldset>
      <div className="field">
        <label className="label" htmlFor="rx-note">
          {needsNote ? COPY.noteLabelNeeded : COPY.noteLabel}
        </label>
        <textarea
          id="rx-note"
          className="field-box input"
          rows={4}
          maxLength={NOTE_MAX}
          required={needsNote}
          aria-invalid={noteError ? true : undefined}
          aria-describedby={noteError ? "rx-note-err rx-note-hint" : "rx-note-hint"}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        {noteError && (
          <p className="field-err" id="rx-note-err">
            {noteError}
          </p>
        )}
        <p className="hint" id="rx-note-hint">
          {COPY.noteHint}
        </p>
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {asking ? (
        <div className="reject-ask" role="group" aria-labelledby={`${group}-ask`}>
          <p id={`${group}-ask`} ref={question} tabIndex={-1}>
            <strong>{revoke ? COPY.ask.revoke : COPY.ask.reject}</strong>
          </p>
          <ul>
            {orders.map((o) => (
              <li key={o.number}>{outcome(o)}</li>
            ))}
            {orders.length === 0 && <li>{COPY.ask.none}</li>}
          </ul>
          {orders.length > 0 && (
            <p>
              {COPY.ask.message({
                cancel: orders.some((o) => o.onReject === "cancel"),
                hold: orders.some((o) => o.onReject === "hold"),
                refund: orders.some((o) => o.onReject === "cancel" && takenOnline(o)),
                late: orders.some(
                  (o) => o.onReject === "cancel" && o.method === "prepaid" && !takenOnline(o),
                ),
                stays: orders.some((o) => o.onReject === null),
              })}
            </p>
          )}
          <div className="action-row">
            <Button variant="quiet" className="danger" type="submit" busy={busy && COPY.busy}>
              {revoke ? COPY.ask.yesRevoke : COPY.ask.yesReject}
            </Button>
            <Button variant="quiet" type="button" disabled={busy} onClick={() => setAsking(false)}>
              {COPY.ask.back}
            </Button>
          </div>
        </div>
      ) : (
        <div className="decision-foot">
          <p className="consequence">{COPY.rejectConsequence}</p>
          <Button ref={open} variant="quiet" className="danger" type="submit">
            {revoke ? COPY.revoke : COPY.reject}
          </Button>
        </div>
      )}
    </form>
  );
}

/**
 * The forms of a prescription still open to a decision. A pending one offers Approve and Reject
 * as tabs (both forms stay mounted, so a half-typed approval survives a look at the other tab);
 * an approved one offers only the revoke form. Rejected prescriptions are final: no form.
 */
export function DecisionForms({
  rx,
  viewerStatus,
  onDecided,
  onStale,
}: {
  rx: RxStaffView;
  viewerStatus: ViewerStatus;
  onDecided: (r: DecisionResult) => void;
  onStale: () => void;
}) {
  const [tab, setTab] = useState<"approve" | "reject">("approve");
  const ids = useId();
  const props: Wiring = { rx, viewerStatus, send: useDecision(rx, onDecided, onStale) };
  if (rx.status === "approved") return <RejectForm {...props} />;
  const TABS = ["approve", "reject"] as const;
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const next = tab === "approve" ? "reject" : "approve";
    setTab(next);
    document.getElementById(`${ids}-tab-${next}`)?.focus();
    e.preventDefault();
  };
  return (
    <>
      <div className="seg" role="tablist" aria-label={COPY.decisionLabel} onKeyDown={onKeyDown}>
        {TABS.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            id={`${ids}-tab-${t}`}
            aria-selected={tab === t}
            aria-controls={`${ids}-panel-${t}`}
            tabIndex={tab === t ? 0 : -1}
            onClick={() => setTab(t)}
          >
            {COPY[t]}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={`${ids}-panel-approve`}
        aria-labelledby={`${ids}-tab-approve`}
        hidden={tab !== "approve"}
      >
        <ApproveForm {...props} />
      </div>
      <div
        role="tabpanel"
        id={`${ids}-panel-reject`}
        aria-labelledby={`${ids}-tab-reject`}
        hidden={tab !== "reject"}
      >
        <RejectForm {...props} />
      </div>
    </>
  );
}
