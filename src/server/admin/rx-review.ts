/**
 * The staff decision on a prescription (Phase D, Task D4): the review, the order cascade and the
 * audit row, in one transaction. A decision moves its linked orders in the same transaction, so
 * no order is ever confirmed, packed or shipped on an Rx whose rejection has committed, unless it
 * was shipped before that commit. Refunds of the orders a rejection cancels run after the commit. Server only; nothing here logs (an Rx holds a patient name, a
 * review a doctor's and perhaps a pharmacist's registration number).
 */
import type { ObjectId } from "mongodb";
import { z } from "zod";
import { appendAudit } from "../audit.ts";
import { withTransaction } from "../db/transaction.ts";
import { log } from "../log.ts";
import {
  applyTransition,
  listOrdersForRx,
  type OrderDoc,
  type OrderStoreEvent,
} from "../orders/orders.ts";
import { checkBeforeCancel } from "../orders/payment.ts";
import { executeRefund, type RefundOutcome } from "../orders/refunds.ts";
import {
  ORDER_STATUSES,
  RX_REJECTED_CANCEL_REASON,
  type OrderStatus,
  type TransitionErrorCode,
} from "../orders/status.ts";
import { applyRxReview, getRxById } from "../prescriptions/prescriptions.ts";
import {
  reviewRx,
  RxApproveInput,
  RxRejectInput,
  type RxReviewAction,
  type RxReviewError,
} from "../prescriptions/review.ts";
import type { StaffContext } from "./guard.ts";
import { can } from "./permissions.ts";
import { RX_HOLD_REASON, rxRejectEffect } from "./rules.ts";

/**
 * The status the pharmacist's screen showed: the decision applies only if the Rx still has it, so
 * a stale screen can never revoke an approval (a reject is a revoke only with `from: "approved"`).
 */
const RX_FROM = z.enum(["pending", "approved"]);

/** The decision route's body: an approval carries the pharmacist's attestation, a rejection a reason. */
export const RxDecisionBody = z.discriminatedUnion("decision", [
  RxApproveInput.extend({
    decision: z.literal("approve"),
    attested: z.literal(true),
    from: RX_FROM,
  }),
  RxRejectInput.extend({ decision: z.literal("reject"), from: RX_FROM }),
]);
export type RxDecisionBody = z.infer<typeof RxDecisionBody>;

/**
 * What the cascade did to each order on the Rx: moved, or left with the reason why. A cancelled
 * order carries its refund's outcome, `unpaid` for an online order not paid yet (a late payment is
 * refunded) and null for cash on delivery. An unpaid order is left when the gateway could not say
 * whether it was paid (`payment_unchecked`: the cron or staff end it, and it cannot be paid for
 * meanwhile) or holds a payment that does not match (`payment_mismatch`: staff settle it by hand).
 */
export type CascadeReport = {
  moved: { number: string; to: OrderStatus; refund?: RefundOutcome | "unpaid" | null }[];
  untouched: {
    number: string;
    status: OrderStatus;
    why: TransitionErrorCode | "no_edge" | "payment_unchecked" | "payment_mismatch";
  }[];
};

export type DecideRxResult =
  | { ok: true; status: "approved" | "rejected"; revoked: boolean; cascade: CascadeReport }
  | {
      ok: false;
      error:
        | RxReviewError
        | "not_found"
        | "already_reviewed"
        | "decision_conflict"
        | "pharmacist_reg_required";
    };

/** The statuses the cascade reads: all but `cancelled`. An order it cannot move is `no_edge`. */
const LIVE: readonly OrderStatus[] = ORDER_STATUSES.filter((s) => s !== "cancelled");

/** What `decision` does to an order in `status`; null leaves it as it is (`no_edge`). */
function eventFor(
  decision: RxDecisionBody["decision"],
  status: OrderStatus,
  revoked: boolean,
): OrderStoreEvent | null {
  if (decision === "approve") {
    return status === "placed" || status === "on_hold" ? { type: "confirm" } : null;
  }
  switch (rxRejectEffect(status)) {
    case "cancel":
      return { type: "cancel", reason: RX_REJECTED_CANCEL_REASON };
    case "hold":
      return { type: "hold", reason: revoked ? RX_HOLD_REASON.revoked : RX_HOLD_REASON.rejected };
    default:
      return null;
  }
}

type HeldWhy = "payment_unchecked" | "payment_mismatch";

/**
 * Before a rejection, asks the gateway about each unpaid order on the Rx (`checkBeforeCancel`,
 * outside the transaction: it is a network call). `cleared` may be cancelled; `held` may not, and
 * says why. A payment found places its order, which the cascade then cancels with a refund. A
 * payment that lands after this is refunded by `capturePayment` or the cron's sweep.
 */
async function checkUnpaidOrders(
  rxId: ObjectId,
  from: RxDecisionBody["from"],
  now: Date,
): Promise<{ cleared: ReadonlySet<string>; held: ReadonlyMap<string, HeldWhy> }> {
  const cleared = new Set<string>();
  const held = new Map<string, HeldWhy>();
  // Refused below when the status is another, so nothing is asked.
  if ((await getRxById(rxId))?.status !== from) return { cleared, held };
  for (const order of await listOrdersForRx(rxId, ["pending_payment"])) {
    const id = order._id.toHexString();
    const check = await checkBeforeCancel(order, now, "rx_rejected");
    if (check === "clear") cleared.add(id);
    else if (check === "mismatch") held.set(id, "payment_mismatch");
    else if (check === "unavailable") held.set(id, "payment_unchecked");
  }
  return { cleared, held };
}

/**
 * Aborts the transaction: the Rx left the status it was read in between the read and the write
 * (another decision won); the answer is `already_reviewed`, and a retry reads `decision_conflict`.
 */
class AlreadyReviewed extends Error {}

/**
 * Decides Rx `rxId`. A staff member without `rx.decide` (a pharmacist with no registration number;
 * an admin needs none) is refused before any read: `pharmacist_reg_required` (ruling R5; the route
 * lets them in on `rx.read`). Then, inside one `withTransaction`:
 *
 * 1. read the Rx (missing: `not_found`); its status must be the body's `from` (else
 *    `decision_conflict`, nothing written: ruling R5's refinement). The check is inside the
 *    transaction, so the driver's write-conflict retry re-checks it against the winner;
 * 2. `reviewRx` with the reviewer recorded (name, role, and a registration number if they have one); `not_pending` and `final` stay `already_reviewed`
 *    (R5; with `from` checked first they are out of reach), any other refusal is returned as it is;
 *    nothing is written on a refusal;
 * 3. `applyRxReview` conditional on the status read; a miss throws, aborting: `already_reviewed`;
 * 4. the cascade: an approval `confirm`s every `placed` or `on_hold` order on the Rx. A rejection
 *    or revoke (`rxRejectEffect`) cancels every order still waiting on it (`pending_payment`,
 *    `placed`, `on_hold`) with `RX_REJECTED_CANCEL_REASON`, and `hold`s a `confirmed` or `packed`
 *    one (`RX_HOLD_REASON`, 7-day auto-cancel). Each goes through `applyTransition` in this
 *    session, so each writes its own `order.status` audit row and customer message in this
 *    transaction. A refused transition is reported in `untouched` with its code, an unpaid order
 *    the gateway could not be asked about as `payment_unchecked`, and the rest as `no_edge`;
 * 5. the `rx.approve` / `rx.reject` audit row, last, so its counts are known: a failed insert
 *    aborts the whole decision.
 *
 * After the commit each cancelled order that was paid is refunded in full (`executeRefund`, which
 * holds the order's lease, so a repeat or the cron never refunds twice). A refund that fails never
 * undoes the decision: the order is cancelled and `refund_pending`, and the cron finishes it.
 *
 * Write conflicts are never caught: the Rx is in the write set of every order transition that
 * judges it (`applyTransition`'s Rx lock), so a pack or ship racing this decision conflicts with
 * it and the driver retries the loser from the start. Every order on the Rx lands either moved by
 * the cascade or past its reach (shipped before the decision committed). A COD placement and a
 * capture take the same lock, and cancel an order whose Rx they find rejected. A customer's cancel
 * writes the same order, so it conflicts too: whichever commits first cancels it, once.
 *
 * An unknown commit result is rethrown like any error: the decision may have landed. The caller
 * must not answer it as a refusal (the cron runs any refund it left due); a retry then reads `decision_conflict` (the Rx is no longer in
 * `from`), so read the Rx back to tell the two apart.
 *
 * Only orders that need an Rx carry an `rxId` (`orders/place.ts`), so the cascade only ever
 * touches `rxRequired` orders.
 */
export async function decideRx(i: {
  rxId: ObjectId;
  body: RxDecisionBody;
  staff: StaffContext;
  now: Date;
}): Promise<DecideRxResult> {
  const { rxId, body, staff, now } = i;
  if (!can(staff.user, "rx.decide")) {
    return { ok: false, error: "pharmacist_reg_required" };
  }
  const action: RxReviewAction =
    body.decision === "approve"
      ? {
          type: "approve",
          input: {
            doctorName: body.doctorName,
            doctorRegNo: body.doctorRegNo,
            rxDate: body.rxDate,
            ...(body.validUntil === undefined ? {} : { validUntil: body.validUntil }),
          },
        }
      : {
          type: "reject",
          input: { reason: body.reason, ...(body.note === undefined ? {} : { note: body.note }) },
        };

  const { cleared, held } =
    body.decision === "reject"
      ? await checkUnpaidOrders(rxId, body.from, now)
      : { cleared: new Set<string>(), held: new Map<string, HeldWhy>() };
  let decided: { result: DecideRxResult; refunds: Map<string, ObjectId> };
  const refused = (error: Extract<DecideRxResult, { ok: false }>["error"]) => ({
    result: { ok: false as const, error },
    refunds: new Map<string, ObjectId>(),
  });
  try {
    decided = await withTransaction(async (session): Promise<typeof decided> => {
      const rx = await getRxById(rxId, session);
      if (!rx) return refused("not_found");
      if (rx.status !== body.from) return refused("decision_conflict");

      const reviewed = reviewRx(rx, action, {
        at: now,
        by: staff.user._id.toHexString(),
        byName: staff.displayName,
        byRole: staff.role,
        // Never a blank or invented number: an admin without one is recorded with none.
        pharmacistRegNo: staff.user.staff?.pharmacistRegNo?.trim() || null,
        ...(body.decision === "approve" ? { attested: body.attested } : {}),
      });
      if (!reviewed.ok) {
        const { error } = reviewed;
        return refused(error === "not_pending" || error === "final" ? "already_reviewed" : error);
      }
      const { set } = reviewed;
      if (!(await applyRxReview(rxId, reviewed.from, set, now, session))) {
        throw new AlreadyReviewed();
      }
      const revoked = set.status === "rejected" && set.review.revoked;

      const cascade: CascadeReport = { moved: [], untouched: [] };
      // Rebuilt by every run of this callback; only the committed run's is acted on.
      const refunds = new Map<string, ObjectId>();
      for (const order of await listOrdersForRx(rxId, LIVE, session)) {
        const { number, status } = order;
        const event = eventFor(body.decision, status, revoked);
        if (event === null) {
          cascade.untouched.push({ number, status, why: "no_edge" });
          continue;
        }
        const why =
          held.get(order._id.toHexString()) ??
          // Blocked since the check: never cancelled blind.
          (order.payment.checkBlocked === true && !cleared.has(order._id.toHexString())
            ? ("payment_unchecked" as const)
            : null);
        if (status === "pending_payment" && why !== null) {
          cascade.untouched.push({ number, status, why });
          continue;
        }
        const res = await applyTransition({
          order,
          event,
          by: "staff",
          actor: staff.actor,
          now,
          session,
        });
        if (res.ok) {
          if (res.effects.includes("refund")) refunds.set(number, order._id);
          cascade.moved.push({
            number,
            to: res.order.status,
            ...(event.type === "cancel"
              ? { refund: order.payment.method === "prepaid" ? ("unpaid" as const) : null }
              : {}),
          });
        } else if (res.error === "conflict") {
          throw conflictError(order);
        } else {
          cascade.untouched.push({ number, status, why: res.error });
        }
      }

      await appendAudit(
        {
          at: now,
          action: set.status === "approved" ? "rx.approve" : "rx.reject",
          actor: staff.actor,
          target: { type: "prescription", id: rxId.toHexString() },
          meta: {
            revoked,
            ...(set.status === "rejected" ? { reason: set.review.reason } : {}),
            moved: cascade.moved.length,
            untouched: cascade.untouched.length,
          },
        },
        { session },
      );
      return { result: { ok: true, status: set.status, revoked, cascade }, refunds };
    });
  } catch (e) {
    if (e instanceof AlreadyReviewed) return { ok: false, error: "already_reviewed" };
    throw e;
  }

  const { result, refunds } = decided;
  if (result.ok) {
    await Promise.all(
      result.cascade.moved.map(async (m) => {
        const orderId = refunds.get(m.number);
        if (orderId) m.refund = await refundAfterCommit(orderId, now);
      }),
    );
  }
  return result;
}

/** A failed refund never undoes the decision: the order stays `refund_pending` for the cron. */
async function refundAfterCommit(orderId: ObjectId, now: Date): Promise<RefundOutcome> {
  try {
    return await executeRefund(orderId, now);
  } catch (e) {
    log.error("rx rejection refund threw", e, { orderId: orderId.toHexString() });
    return "failed";
  }
}

/**
 * The order changed between this transaction's read and its write without a write conflict,
 * which a snapshot transaction should not allow. Abort (nothing commits) rather than report a
 * cascade that skipped an order.
 */
function conflictError(order: OrderDoc): Error {
  return new Error(`decideRx: order ${order._id.toHexString()} changed during the decision`);
}
