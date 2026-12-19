"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { formatRupees } from "@/lib/format/rupees";
import type { StaffOrderRow } from "@/server/admin/orders";
import type { RefundOutcome } from "@/server/orders/refunds";
import { adminFetch } from "./admin-api";
import { ADMIN_COPY } from "./admin-copy";

const COPY = ADMIN_COPY.queues;

/** What the last action said: shown in its section (or on the order) until the next one. */
export type Said = { kind: "ok" | "error"; text: string };

/**
 * A refusal in the server's own words for its code (every code the queue routes answer has one),
 * else by status. Only a transport failure (status 0) blames the connection.
 */
export function failureText(status: number, error: string): string {
  const known = COPY.errors as Record<string, string>;
  if (status !== 0 && Object.hasOwn(known, error)) return known[error]!;
  if (status === 401) return known.unauthenticated!;
  if (status === 409) return known.stale!;
  if (status === 429) return known.rate_limited!;
  if (status === 403) return known.forbidden!;
  if (status === 404) return known.not_found!;
  if (status === 400) return known.invalid_request!;
  return status >= 500 ? known.server! : known.network!;
}

/** A refund outcome (`executeRefund`) in words. */
export function refundText(outcome: RefundOutcome | null): string {
  if (outcome === "requested") return COPY.refund.requested;
  if (outcome === "processed") return COPY.refund.processed;
  if (outcome === "blocked") return COPY.refund.blocked;
  if (outcome === "not_due") return COPY.refund.notDue;
  return COPY.refund.later;
}

export type Act = {
  busy: boolean;
  said: Said | null;
  /** POSTs `body` to `path` unless a request of this group is in flight (then false, nothing sent). */
  run: <T>(path: string, body: unknown, ok: (data: T) => string) => Promise<boolean>;
};

/**
 * One request at a time for a group of buttons (a queue section, or one order): a double click,
 * or a click on another row while one is in flight, sends nothing. The answer is said in words,
 * and `reload` runs after every answer the server gave (a success, or a refusal that may mean the
 * order moved), so the screen shows the order as it now is. Nothing is retried by itself.
 */
export function useAct(
  reload: () => void,
  /** Hears each server answer and whether it calls for a reload (the order detail's notice). */
  onAnswer?: (said: Said, reload: boolean) => void,
): Act {
  const lock = useRef(false);
  const answer = useRef(onAnswer);
  useEffect(() => {
    answer.current = onAnswer;
  });
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
  const run = useCallback(
    async <T,>(path: string, body: unknown, ok: (data: T) => string) => {
      if (lock.current) return false;
      lock.current = true;
      setBusy(true);
      setSaid(null);
      const res = await adminFetch<T>(path, { method: "POST", body });
      lock.current = false;
      setBusy(false);
      const said: Said = res.ok
        ? { kind: "ok", text: ok(res.data) }
        : { kind: "error", text: failureText(res.status, res.error) };
      const again = res.ok || [400, 404, 409].includes(res.status);
      setSaid(said);
      answer.current?.(said, again);
      if (again) reload();
      return res.ok;
    },
    [reload],
  );
  return { busy, said, run };
}

/** The last answer: a polite status for a success, an alert for a refusal. */
export function SaidLine({ said }: { said: Said | null }) {
  return (
    <>
      <p className="q-said" role="status">
        {said?.kind === "ok" ? said.text : ""}
      </p>
      {said?.kind === "error" && (
        <p className="q-said bad" role="alert">
          {said.text}
        </p>
      )}
    </>
  );
}

/**
 * A button that asks before it acts: the first press shows the question with "Confirm" and "Not
 * now" (focus moves to the question; Escape is Not now), and only "Confirm" runs `onYes`, which closes it again. `children` are extra
 * fields the question needs (the reason for "No refund needed").
 */
export function Confirm({
  label,
  question,
  busy,
  danger,
  onYes,
  beforeOpen,
  children,
}: {
  label: string;
  question: ReactNode;
  busy: boolean;
  danger?: boolean;
  /** Runs on the first press; false keeps the question closed (a field it needs is not right). */
  beforeOpen?: () => boolean;
  /** Returns false to keep the question open (a field it needs is missing). */
  onYes: () => boolean | void;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const qid = useId();
  const box = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) box.current?.focus();
    else if (wasOpen.current) trigger.current?.focus();
    wasOpen.current = open;
  }, [open]);
  if (!open) {
    return (
      <button
        ref={trigger}
        type="button"
        className={danger ? "btn sm danger" : "btn sm"}
        disabled={busy}
        onClick={() => {
          if (!beforeOpen || beforeOpen()) setOpen(true);
        }}
      >
        {label}
      </button>
    );
  }
  return (
    <span
      className="q-ask"
      role="group"
      aria-labelledby={qid}
      tabIndex={-1}
      ref={box}
      onKeyDown={(e) => {
        if (e.key === "Escape") setOpen(false);
      }}
    >
      <span id={qid}>{question}</span>
      {children}
      <span className="q-acts">
        <button
          type="button"
          className={danger ? "btn sm danger solid" : "btn sm primary"}
          disabled={busy}
          onClick={() => {
            if (onYes() !== false) setOpen(false);
          }}
        >
          {COPY.act.confirm}
        </button>
        <button
          type="button"
          className="btn sm ghost"
          disabled={busy}
          onClick={() => setOpen(false)}
        >
          {COPY.act.keep}
        </button>
      </span>
    </span>
  );
}

export type QueueRow = Pick<
  StaffOrderRow,
  "number" | "rev" | "method" | "paymentStatus" | "payablePaise" | "flags"
>;

const orderPath = (number: string, tail: "payment-check" | "refund" | "return" | "actions") =>
  `/api/admin/orders/${encodeURIComponent(number)}/${tail}`;

type CheckOutcome = "placed" | "already" | "refunding" | "mismatch" | "released" | "cancelled";

/** An unpaid order the cron stopped checking: "Check again", and "Cancel unpaid" after a question. */
export function CheckBlockedActions({ row, act }: { row: QueueRow; act: Act }) {
  const path = orderPath(row.number, "payment-check");
  return (
    <span className="q-acts">
      <button
        type="button"
        className="btn sm"
        disabled={act.busy}
        onClick={() =>
          void act.run<{ outcome: CheckOutcome }>(
            path,
            { action: "recheck", expectedRev: row.rev },
            (d) => COPY.done[d.outcome],
          )
        }
      >
        {COPY.act.recheck}
      </button>
      <Confirm
        label={COPY.act.cancelUnpaid}
        question={COPY.ask.cancelUnpaid}
        busy={act.busy}
        danger
        onYes={() =>
          void act.run(
            path,
            { action: "cancel_unpaid", expectedRev: row.rev },
            () => COPY.done.cancelled,
          )
        }
      />
    </span>
  );
}

const REFUND_ID = /^rfnd_[A-Za-z0-9_-]{1,60}$/;

/**
 * A refund the system blocked: "Retry refund" (after a question) only for a block that may clear
 * (`rejected`, `payments_disabled`); for `already_refunded` and `amount_mismatch` only "Mark
 * refunded" with the Razorpay refund id, checked here for its shape and by the server with Razorpay.
 */
export function RefundBlockedActions({ row, act }: { row: QueueRow; act: Act }) {
  const [refundId, setRefundId] = useState("");
  const [bad, setBad] = useState(false);
  const id = useId();
  const block = row.flags.refundBlocked;
  if (block === null) return null;
  const path = orderPath(row.number, "refund");
  if (block === "rejected" || block === "payments_disabled") {
    return (
      <Confirm
        label={COPY.act.retry}
        question={COPY.ask.retry(formatRupees(row.payablePaise))}
        busy={act.busy}
        onYes={() =>
          void act.run<{ refund: RefundOutcome | null }>(
            path,
            { action: "retry", expectedRev: row.rev },
            (d) => refundText(d.refund),
          )
        }
      />
    );
  }
  /** The id as it will be sent, or null (and the field marked) when it is not a refund id. */
  const checked = () => {
    const ok = REFUND_ID.test(refundId.trim());
    setBad(!ok);
    return ok;
  };
  return (
    <span className="q-acts">
      <label className="sr-only" htmlFor={`${id}-r`}>
        {COPY.refundId.label}
      </label>
      <input
        id={`${id}-r`}
        className="input q-refund"
        placeholder="rfnd_…"
        autoComplete="off"
        spellCheck={false}
        value={refundId}
        aria-invalid={bad || undefined}
        aria-describedby={bad ? `${id}-e` : undefined}
        onChange={(e) => setRefundId(e.target.value)}
      />
      <Confirm
        label={COPY.act.markRefunded}
        question={
          // With amount_mismatch the order total is not what was captured, so name no figure.
          block === "amount_mismatch"
            ? COPY.ask.markRefundedCaptured(refundId.trim())
            : COPY.ask.markRefunded(refundId.trim(), formatRupees(row.payablePaise))
        }
        busy={act.busy}
        beforeOpen={checked}
        onYes={() => {
          // The field stays editable: check what will be sent, not what was asked about.
          if (!checked()) return false;
          void act.run(
            path,
            { action: "mark_refunded", refundId: refundId.trim(), expectedRev: row.rev },
            () => COPY.done.markedRefunded,
          );
          return true;
        }}
      />
      {bad && (
        <span id={`${id}-e`} className="q-err">
          {COPY.refundId.bad}
        </span>
      )}
    </span>
  );
}

/** An open return: approve (with a refund online; outside the app for COD) or reject. */
export function ReturnDecision({ row, act }: { row: QueueRow; act: Act }) {
  const path = orderPath(row.number, "return");
  const cod = row.method === "cod";
  return (
    <span className="q-acts">
      <Confirm
        label={cod ? COPY.act.approveCod : COPY.act.approveRefund}
        question={
          cod ? COPY.ask.approveCod : COPY.ask.approveRefund(formatRupees(row.payablePaise))
        }
        busy={act.busy}
        onYes={() =>
          void act.run<{ refund: RefundOutcome | null }>(
            path,
            { action: "approve", expectedRev: row.rev },
            (d) => (cod ? COPY.done.approvedCod : refundText(d.refund)),
          )
        }
      />
      <Confirm
        label={COPY.act.reject}
        question={COPY.ask.reject}
        busy={act.busy}
        danger
        onYes={() =>
          void act.run(path, { action: "reject", expectedRev: row.rev }, () => COPY.done.rejected)
        }
      />
    </span>
  );
}

/** One plain action behind a question: COD cash collected, return cash handed back, the Rx hold. */
export function SimpleAction({
  row,
  act,
  kind,
}: {
  row: QueueRow;
  act: Act;
  kind: "codCollected" | "settle" | "hold";
}) {
  const [path, body, done] =
    kind === "codCollected"
      ? [orderPath(row.number, "actions"), { action: "cod_collected" }, COPY.done.codCollected]
      : kind === "settle"
        ? [orderPath(row.number, "return"), { action: "settle" }, COPY.done.settled]
        : [
            orderPath(row.number, "actions"),
            { action: "hold", reason: "rx_query" },
            COPY.done.held,
          ];
  return (
    <Confirm
      label={COPY.act[kind]}
      question={
        kind === "hold"
          ? COPY.ask.hold(
              row.method === "prepaid" &&
                (row.paymentStatus === "paid" || row.paymentStatus === "refund_pending"),
            )
          : COPY.ask[kind]
      }
      busy={act.busy}
      onYes={() => void act.run(path, { ...body, expectedRev: row.rev }, () => done)}
    />
  );
}
