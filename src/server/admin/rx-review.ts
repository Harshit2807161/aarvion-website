/**
 * The staff decision on a prescription (Phase D, Task D4): the review, the order cascade and the
 * audit row, in one transaction. A decision moves its linked orders in the same transaction, so
 * no order is ever confirmed, packed or shipped on an Rx whose rejection has committed, unless it
 * was shipped before that commit. Server only; nothing here logs (an Rx holds a patient name, a
 * review a doctor's and perhaps a pharmacist's registration number).
 */
import type { ObjectId } from "mongodb";
import { z } from "zod";
import { appendAudit } from "../audit.ts";
import { withTransaction } from "../db/transaction.ts";
import {
  applyTransition,
  listOrdersForRx,
  type OrderDoc,
  type OrderStoreEvent,
} from "../orders/orders.ts";
import type { OrderStatus, TransitionErrorCode } from "../orders/status.ts";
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
import { RX_HOLD_REASON } from "./rules.ts";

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

/** What the cascade did to each order on the Rx: moved, or left with the reason why. */
export type CascadeReport = {
  moved: { number: string; to: OrderStatus }[];
  untouched: { number: string; status: OrderStatus; why: TransitionErrorCode | "no_edge" }[];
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

/** The statuses each decision moves: an approval confirms, a rejection or revoke holds. */
const MOVES = {
  approve: ["placed", "on_hold"],
  reject: ["placed", "confirmed", "packed"],
} as const satisfies Record<RxDecisionBody["decision"], readonly OrderStatus[]>;
/**
 * Read only for the report: no edge to move them (`no_edge`). Cancelled orders are not read. A
 * `pending_payment` order left here is held by its capture if that comes later (`applyTransition`
 * reads the Rx under its lock), so no order goes live on a rejected Rx. An `on_hold` order (an
 * approval moves it) is reported on a rejection, so the pharmacist sees it is still held and
 * waiting for its 7-day auto-cancel (D24 Minor 6; whether to cancel it at once is the owner's).
 */
const REPORTED: readonly OrderStatus[] = ["pending_payment", "on_hold", "shipped", "delivered"];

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
 * 4. the cascade: an approval `confirm`s every `placed` or `on_hold` order on the Rx, a rejection
 *    `hold`s every `placed`, `confirmed` or `packed` one with `RX_HOLD_REASON.rejected` (from
 *    pending) or `.revoked` (from approved), each through `applyTransition` in this session, so
 *    each writes its own `order.status` audit row and customer message in this transaction. A
 *    refused transition is reported in `untouched` with its code; `pending_payment`, `shipped` and
 *    `delivered` orders (and `on_hold` ones on a rejection) are reported as `no_edge`;
 * 5. the `rx.approve` / `rx.reject` audit row, last, so its counts are known: a failed insert
 *    aborts the whole decision.
 *
 * Write conflicts are never caught: the Rx is in the write set of every order transition that
 * judges it (`applyTransition`'s Rx lock), so a pack or ship racing this decision conflicts with
 * it and the driver retries the loser from the start. Every order on the Rx lands either moved by
 * the cascade or past its reach (shipped before the decision committed). A COD placement and a
 * capture take the same lock, and hold an order whose Rx they find rejected.
 *
 * An unknown commit result is rethrown like any error: the decision may have landed. The caller
 * must not answer it as a refusal; a retry then reads `decision_conflict` (the Rx is no longer in
 * `from`), so read the Rx back to tell the two apart.
 *
 * Only orders that need an Rx carry an `rxId` (`orders/place.ts`), so the cascade's holds are
 * always on `rxRequired` orders (ruling R8: the 7-day auto-cancel with refund applies to them).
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

  try {
    return await withTransaction(async (session): Promise<DecideRxResult> => {
      const rx = await getRxById(rxId, session);
      if (!rx) return { ok: false, error: "not_found" };
      if (rx.status !== body.from) return { ok: false, error: "decision_conflict" };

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
        return {
          ok: false,
          error: error === "not_pending" || error === "final" ? "already_reviewed" : error,
        };
      }
      const { set } = reviewed;
      if (!(await applyRxReview(rxId, reviewed.from, set, now, session))) {
        throw new AlreadyReviewed();
      }
      const revoked = set.status === "rejected" && set.review.revoked;

      const moves: readonly OrderStatus[] = MOVES[body.decision];
      const event: OrderStoreEvent =
        body.decision === "approve"
          ? { type: "confirm" }
          : { type: "hold", reason: revoked ? RX_HOLD_REASON.revoked : RX_HOLD_REASON.rejected };
      const cascade: CascadeReport = { moved: [], untouched: [] };
      for (const order of await listOrdersForRx(rxId, [...moves, ...REPORTED], session)) {
        if (!moves.includes(order.status)) {
          cascade.untouched.push({ number: order.number, status: order.status, why: "no_edge" });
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
          cascade.moved.push({ number: order.number, to: res.order.status });
        } else if (res.error === "conflict") {
          throw conflictError(order);
        } else {
          cascade.untouched.push({ number: order.number, status: order.status, why: res.error });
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
      return { ok: true, status: set.status, revoked, cascade };
    });
  } catch (e) {
    if (e instanceof AlreadyReviewed) return { ok: false, error: "already_reviewed" };
    throw e;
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
