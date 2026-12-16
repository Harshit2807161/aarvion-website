"use client";

import { useEffect, useId, useRef } from "react";
import { ADMIN_COPY } from "./admin-copy";

const COPY = ADMIN_COPY.products;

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
 * The words for a refused write. `res.error` is the server's code; an unknown code falls back on
 * the status (a 429 from the limiter has its own), then on the generic line.
 */
export function failureText(res: { status: number; error: string }): string {
  const errors: Record<string, string> = COPY.errors;
  return (
    errors[res.error] ??
    (res.status === 429 ? COPY.errors.rate_limited : undefined) ??
    (res.status === 403 ? COPY.errors.forbidden : undefined) ??
    (res.status === 0 ? COPY.errors.network : COPY.errors.other)
  );
}
