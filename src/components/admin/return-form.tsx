"use client";

import "./zod-jitless"; // first: see that file
import { useId, useRef, useState, type FormEvent } from "react";
import { formatIstStamp } from "@/components/orders/order-time";
import { RETURN_REASONS, RETURN_WINDOW_MS } from "@/server/admin/rules";
import { adminFetch } from "./admin-api";
import { ADMIN_COPY } from "./admin-copy";
import { failureText, SaidLine, type Said } from "./queue-actions";

const COPY = ADMIN_COPY.queues.returnForm;
const ERR = ADMIN_COPY.queues.errors;
const IST_OFFSET_MS = 330 * 60_000;
const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/**
 * A `datetime-local` value read as Asia/Kolkata wall time ("2026-11-30T10:00" is
 * "2026-11-30T04:30:00.000Z"), or null for anything else, an impossible date included.
 */
export function istInputToIso(value: string): string | null {
  const m = LOCAL.exec(value);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const utc = Date.UTC(y, mo - 1, d, h, mi);
  const back = new Date(utc);
  if (back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || h > 23 || mi > 59) return null;
  return new Date(utc - IST_OFFSET_MS).toISOString();
}

/** An instant as a `datetime-local` value in IST. */
const istInput = (ms: number) => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 16);

/**
 * Opening a return on a delivered order (`returns.act`): the reason, when the customer reported
 * the problem (a date and time in IST, sent as an ISO instant) and an optional note. The 48-hour
 * deadline is computed from the delivery and shown; a report after it, before the delivery or in
 * the future is refused here as the server would refuse it, and the server still judges. One
 * request at a time; `onDone` hears every server answer (the order page shows it and reloads).
 */
export function ReturnForm({
  number,
  rev,
  deliveredAt,
  disabled = false,
  onDone,
}: {
  number: string;
  /** The order's rev as last read; a reload passes the new one and keeps what was typed. */
  rev: number;
  deliveredAt: string;
  /** While the order is being read again (its rev is out of date), nothing can be sent. */
  disabled?: boolean;
  /** After a server answer, with what it said; reloads the order unless nothing could have changed. */
  onDone: (said: Said, reload: boolean) => void;
}) {
  const id = useId();
  const [reason, setReason] = useState("");
  const [when, setWhen] = useState("");
  const [note, setNote] = useState("");
  const [said, setSaid] = useState<Said | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const delivered = Date.parse(deliveredAt);
  const deadline = delivered + RETURN_WINDOW_MS;

  const refuse = (text: string) => setSaid({ kind: "error", text });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (lock.current || disabled) return;
    if (!(RETURN_REASONS as readonly string[]).includes(reason)) return refuse(COPY.missingReason);
    const reportedAt = istInputToIso(when);
    if (!reportedAt) return refuse(COPY.missingTime);
    const at = Date.parse(reportedAt);
    if (at > Date.now()) return refuse(ERR.reported_in_future);
    if (at < delivered) return refuse(ERR.reported_before_delivery);
    if (at > deadline) return refuse(ERR.window_closed);
    lock.current = true;
    setBusy(true);
    setSaid(null);
    const trimmed = note.trim();
    const res = await adminFetch(`/api/admin/orders/${encodeURIComponent(number)}/return`, {
      method: "POST",
      body: {
        action: "open",
        reason,
        reportedAt,
        ...(trimmed ? { note: trimmed } : {}),
        expectedRev: rev,
      },
    });
    lock.current = false;
    setBusy(false);
    const answer: Said = res.ok
      ? { kind: "ok", text: ADMIN_COPY.queues.done.opened }
      : { kind: "error", text: failureText(res.status, res.error) };
    setSaid(answer);
    onDone(answer, res.ok || [400, 404, 409].includes(res.status));
  }

  return (
    <form className="q-return" onSubmit={(e) => void submit(e)} noValidate>
      <p className="why">{COPY.deadline(formatIstStamp(new Date(deadline).toISOString()))}</p>
      <div className="q-grid">
        <div className="field">
          <label htmlFor={`${id}-reason`}>{COPY.reason}</label>
          <select
            id={`${id}-reason`}
            className="select"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          >
            <option value="">{COPY.choose}</option>
            {RETURN_REASONS.map((r) => (
              <option key={r} value={r}>
                {COPY.reasons[r]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-when`}>{COPY.reportedAt}</label>
          <input
            id={`${id}-when`}
            className="input"
            type="datetime-local"
            min={istInput(Math.ceil(delivered / 60_000) * 60_000)}
            max={istInput(deadline)}
            value={when}
            aria-describedby={`${id}-hint`}
            onChange={(e) => setWhen(e.target.value)}
          />
          <span id={`${id}-hint`} className="hint">
            {COPY.reportedHint}
          </span>
        </div>
        <div className="field q-full">
          <label htmlFor={`${id}-note`}>{COPY.note}</label>
          <input
            id={`${id}-note`}
            className="input"
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
      </div>
      <SaidLine said={said} />
      <div>
        <button type="submit" className="btn primary" disabled={busy || disabled}>
          {COPY.submit}
        </button>
      </div>
    </form>
  );
}
