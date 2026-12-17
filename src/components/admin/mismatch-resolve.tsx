"use client";

import { useId, useState } from "react";
import type { MismatchRow } from "@/server/admin/queues";
import { ADMIN_COPY } from "./admin-copy";
import { Confirm, type Act } from "./queue-actions";

const COPY = ADMIN_COPY.queues;
const PATH = "/api/admin/queues/mismatches/resolve";
const WHYS = ["duplicate_report", "test_payment", "other"] as const;

/**
 * Closing one payment mismatch: "I refunded it in Razorpay" (the server asks Razorpay that the
 * payment is refunded in full, else `not_refunded_at_gateway`) and, for an admin only, "No refund
 * needed" with a required reason. Both ask first; nothing here moves money.
 */
export function MismatchResolve({
  row,
  isAdmin,
  act,
}: {
  row: Pick<MismatchRow, "orderId" | "paymentId">;
  isAdmin: boolean;
  act: Act;
}) {
  const [why, setWhy] = useState("");
  const [missing, setMissing] = useState(false);
  const id = useId();
  const ids = { orderId: row.orderId, paymentId: row.paymentId };
  const noRefund = () => {
    if (!WHYS.includes(why as (typeof WHYS)[number])) {
      setMissing(true);
      return false;
    }
    setMissing(false);
    void act.run(PATH, { ...ids, resolution: "no_refund_needed", why }, () => COPY.done.resolved);
    return true;
  };
  return (
    <span className="q-acts">
      <Confirm
        label={COPY.act.refundedInRazorpay}
        question={COPY.ask.refundedInRazorpay}
        busy={act.busy}
        onYes={() =>
          void act.run(
            PATH,
            { ...ids, resolution: "refunded_in_dashboard" },
            () => COPY.done.resolved,
          )
        }
      />
      {isAdmin && (
        <Confirm
          label={COPY.act.noRefund}
          question={COPY.ask.noRefund}
          busy={act.busy}
          onYes={noRefund}
        >
          <span className="q-field">
            <label htmlFor={`${id}-w`}>{COPY.why.label}</label>
            <select
              id={`${id}-w`}
              className="select"
              value={why}
              aria-invalid={missing || undefined}
              aria-describedby={missing ? `${id}-e` : undefined}
              onChange={(e) => setWhy(e.target.value)}
            >
              <option value="">{COPY.why.choose}</option>
              {WHYS.map((w) => (
                <option key={w} value={w}>
                  {COPY.why[w]}
                </option>
              ))}
            </select>
            {missing && (
              <span id={`${id}-e`} className="q-err">
                {COPY.errors.why_required}
              </span>
            )}
          </span>
        </Confirm>
      )}
    </span>
  );
}
