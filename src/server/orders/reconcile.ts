import type { AuditEntry } from "../audit.ts";
import { getDeps } from "../deps.ts";
import { GatewayError } from "../providers/types.ts";
import {
  applyTransition,
  listDueRefunds,
  listUnpaidCancels,
  listPendingPayments,
  listRequestedRefunds,
  listStaleHolds,
  recordPaymentCheck,
  recordPaymentCheckError,
  stampRefundPolled,
  stampSwept,
  type OrderDoc,
} from "./orders.ts";
import { capturePayment, type CaptureOutcome } from "./payment.ts";
import { executeRefund, markRefundProcessed, releaseFailedRefund } from "./refunds.ts";
import { CAPTURE_CHECK_AFTER_MS, ON_HOLD_TTL_MS, PENDING_PAYMENT_TTL_MS } from "./rules.ts";

/**
 * The reconcile cron (O13): settles every state a lost checkout callback or webhook can leave.
 * There is no lock, so two runs may overlap: every step acts through a conditional write
 * (`applyTransition`'s `{ status, rev }`, `capturePayment`'s conditions, the refund lease), and
 * the loser of a race writes nothing. Each step reads one batch of at most `RECONCILE_BATCH`
 * orders, oldest first, chosen by the run's `now`; each order's writes are stamped with a fresh
 * `getDeps().now()`, because one run can take a while. An error skips only its order (or its
 * step) and is logged by order id and error name. Every order write is a store function
 * (`orders.ts`).
 */

/** At most this many orders per step and run; the next run (10 minutes later) takes the rest. */
export const RECONCILE_BATCH = 50;
/**
 * Each step stops starting orders after this long (by `getDeps().now()`), leaving the rest of its
 * batch to the next run, so a slow gateway in one step cannot keep the later steps from running
 * inside the route's `maxDuration` (60 s; six steps of 9 s). An order already started finishes,
 * so a step can overrun by one order's gateway calls.
 */
export const STEP_BUDGET_MS = 9_000;
/**
 * After this long (by `getDeps().now()`) a run starts no new step and its steps start no new
 * order, so a run whose steps each overran still ends before `maxDuration` (60 s).
 */
export const RUN_BUDGET_MS = 50_000;
/** A refund requested this long ago without a webhook is polled at the gateway. */
export const REFUND_POLL_AFTER_MS = 3_600_000;
/** The sweep reads unpaid cancels this recent; each is checked at most once per run within it. */
export const SWEEP_WINDOW_MS = 86_400_000;
/** A sweep check is skipped when the order was swept this recently (an overlapping run). */
export const SWEEP_GAP_MS = 300_000;

/** How many orders each step changed in this run. */
export type ReconcileCounts = {
  captured: number;
  expired: number;
  refunded: number;
  polled: number;
  lateRefunds: number;
  holdsCancelled: number;
};

const SYSTEM: AuditEntry["actor"] = { type: "system" };

const errorName = (e: unknown): string =>
  e instanceof GatewayError ? `${e.name}:${e.code}` : e instanceof Error ? e.name : "unknown";

/**
 * Runs `act` on each order with a fresh clock; an error is logged and skips only that order. Once
 * the step has used `STEP_BUDGET_MS` it starts no more orders and logs how many it left.
 */
async function each(
  step: string,
  list: readonly OrderDoc[],
  act: (order: OrderDoc, at: Date) => Promise<void>,
  runDeadline = Infinity,
): Promise<void> {
  const deadline = Math.min(getDeps().now().getTime() + STEP_BUDGET_MS, runDeadline);
  for (const [i, order] of list.entries()) {
    if (getDeps().now().getTime() >= deadline) {
      console.info("reconcile", step, "budget spent, left", list.length - i);
      return;
    }
    try {
      await act(order, getDeps().now());
    } catch (e) {
      console.error("reconcile", step, order._id.toHexString(), errorName(e));
    }
  }
}

/** Runs one step; an error outside any one order (its query) is logged and skips the step. */
async function step(name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (e) {
    console.error("reconcile", name, errorName(e));
  }
}

/**
 * Reports every captured payment of the order's gateway order to `capturePayment` (source
 * `reconcile`), oldest first, and returns their outcomes (none when nothing was captured). A
 * second captured payment on one order is a `mismatch` for staff (O10), never refunded here.
 */
async function captureFromGateway(order: OrderDoc, at: Date): Promise<CaptureOutcome[]> {
  const gatewayOrderId = order.payment.gatewayOrderId as string;
  let payments;
  try {
    payments = await getDeps().payments.fetchOrderPayments(gatewayOrderId);
  } catch (e) {
    // A gateway that does not know the order holds no money for it: the same as no payments.
    if (e instanceof GatewayError && e.code === "not_found") return [];
    throw e;
  }
  const outcomes: CaptureOutcome[] = [];
  for (const p of payments) {
    if (p.status !== "captured") continue;
    outcomes.push(await capturePayment({ order, paymentId: p.id, source: "reconcile", now: at }));
  }
  return outcomes;
}

/**
 * One gateway check of an unpaid order (`captureFromGateway`), recorded through the store so the
 * batch rotates: a check that worked stamps `checkedAt` and resets the error count (the order as
 * now stored is returned, null once it left `pending_payment`); a failed one counts an error and,
 * after `PAYMENT_CHECK_MAX_ERRORS` in a row, blocks the order for staff. A failed check returns
 * null and is logged by order id and error name.
 */
async function checkGateway(
  order: OrderDoc,
  at: Date,
): Promise<{ outcomes: CaptureOutcome[]; order: OrderDoc | null } | null> {
  const id = order._id.toHexString();
  let outcomes: CaptureOutcome[];
  try {
    outcomes = await captureFromGateway(order, at);
  } catch (e) {
    console.error("reconcile check", id, errorName(e));
    const code = e instanceof GatewayError ? e.code : e instanceof Error ? e.name : "unknown";
    const permanent = e instanceof GatewayError && PERMANENT_CHECK_ERRORS.has(e.code);
    if (await recordPaymentCheckError({ orderId: order._id, code, permanent, now: at })) {
      console.error("reconcile check blocked", id);
    }
    return null;
  }
  return { outcomes, order: await recordPaymentCheck(order._id, at) };
}

/**
 * Gateway errors that will not clear on their own (our keys or account, a switched-off gateway):
 * only these count towards parking an order. `unavailable`, a timeout or any other error only
 * rotates it, so an outage never hands orders to staff.
 */
const PERMANENT_CHECK_ERRORS: ReadonlySet<GatewayError["code"]> = new Set([
  "rejected",
  "auth",
  "payments_disabled",
]);

/** The order now holds a payment, so it must not be cancelled as unpaid. */
const settled = (o: CaptureOutcome) => o === "placed" || o === "already" || o === "refunding";

/**
 * One reconcile run, steps in order:
 * 1. capture: a prepaid `pending_payment` order with a gateway order, created at least
 *    `CAPTURE_CHECK_AFTER_MS` (15 min) ago, whose gateway order has a captured payment
 *    (`captured` counts the orders placed);
 * 2. expire: a `pending_payment` order created at least `PENDING_PAYMENT_TTL_MS` (60 min) ago is
 *    cancelled by `system`, reason `payment_not_completed` (`expired`). The gateway is asked once
 *    more first (step 1's check of it in this run is reused, so each order is checked once a
 *    run), so an order step 1 did not reach is captured instead; a gateway error skips the order
 *    (never cancel an order that may be paid); an authorised-only or mismatched payment does not
 *    stop the cancel, and a mismatch is never refunded (staff, phase D);
 * 3. refund: a due refund (cancelled, `refund_pending`, unrequested, not blocked, lease free) is
 *    run through `executeRefund`, which claims it and talks to the gateway (`refunded` counts
 *    `requested` and `processed`); `busy`, `refund_unconfirmed` and `failed` wait for a later
 *    run, `blocked` is final (staff);
 * 4. poll: a refund requested at least `REFUND_POLL_AFTER_MS` (1 h) ago and still unsettled is
 *    fetched (`fetchRefund`), least recently polled first (`polledAt`, stamped before the fetch): `processed` → `markRefundProcessed`, `failed` →
 *    `releaseFailedRefund`, so step 3 asks again next run (`polled` counts both). This is the only
 *    path that settles a refund whose webhook arrived before the refund id was recorded;
 * 5. sweep: a prepaid order cancelled from `pending_payment` without a payment (by this cron,
 *    the customer or staff) in the last `SWEEP_WINDOW_MS` (24 h) is checked at the gateway once
 *    more per run (`payment.sweptAt`, claimed before the check, least recently swept first): a
 *    payment captured after the cancel (authorised at the check, captured between the check and
 *    the cancel, or paid in a checkout tab left open) whose webhook was lost goes to
 *    `capturePayment`, which records it and refunds it at once (`lateRefunds` counts
 *    `refunding`); a mismatch is left for staff, never refunded;
 * 6. holds: an `on_hold` order whose last history entry is at least `ON_HOLD_TTL_MS` (7 days)
 *    old is cancelled by `system`, reason `prescription_not_approved` (`holdsCancelled`), and
 *    its refund executed when the effect says so; a refund that does not finish here is due, so
 *    step 3 of a later run finishes it.
 *
 * Each step starts no new order after `STEP_BUDGET_MS` (9 s), and once the run has used
 * `RUN_BUDGET_MS` (50 s) no new step or order starts; what is left waits for the next run.
 *
 * Steps 1 and 2 read the least recently checked orders first and record every check
 * (`checkGateway`): a gateway order the gateway does not know (`not_found`) counts as unpaid; a
 * permanent error (`rejected`, `auth`, `payments_disabled`) counts against the order, and after 6
 * in a row it is left to staff (`payment.check_blocked`); any other error (an outage) only
 * rotates it. Orders whose check never works cannot fill every batch.
 */
export async function reconcile(now: Date): Promise<ReconcileCounts> {
  const counts: ReconcileCounts = {
    captured: 0,
    expired: 0,
    refunded: 0,
    polled: 0,
    lateRefunds: 0,
    holdsCancelled: 0,
  };
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const limit = RECONCILE_BATCH;
  const runDeadline = getDeps().now().getTime() + RUN_BUDGET_MS;
  const runStep = async (name: string, run: () => Promise<void>): Promise<void> => {
    if (getDeps().now().getTime() >= runDeadline) {
      console.info("reconcile", name, "skipped: run budget spent");
      return;
    }
    await step(name, run);
  };
  const eachInRun: typeof each = (name, list, act) => each(name, list, act, runDeadline);
  // Step 1's check of each order in this run (null: it failed), so step 2 asks the gateway once
  // per order per run, not twice (a permanent error then counts once a run).
  const checked = new Map<string, Awaited<ReturnType<typeof checkGateway>>>();

  await runStep("capture", async () => {
    const list = await listPendingPayments({
      createdBefore: ago(CAPTURE_CHECK_AFTER_MS),
      withGatewayOrder: true,
      limit,
    });
    await eachInRun("capture", list, async (order, at) => {
      const check = await checkGateway(order, at);
      checked.set(order._id.toHexString(), check);
      if (check?.outcomes.includes("placed")) counts.captured += 1;
    });
  });

  await runStep("expire", async () => {
    const list = await listPendingPayments({
      createdBefore: ago(PENDING_PAYMENT_TTL_MS),
      withGatewayOrder: false,
      limit,
    });
    await eachInRun("expire", list, async (order, at) => {
      let current: OrderDoc | null = order;
      if (order.payment.gatewayOrderId !== null) {
        const id = order._id.toHexString();
        const reused = checked.has(id);
        const check = reused ? checked.get(id) : await checkGateway(order, at);
        if (!check) return;
        if (!reused && check.outcomes.includes("placed")) counts.captured += 1;
        if (check.outcomes.some(settled)) return;
        current = check.order;
      }
      if (!current) return;
      const res = await applyTransition({
        order: current,
        event: { type: "cancel", reason: "payment_not_completed" },
        by: "system",
        actor: SYSTEM,
        now: at,
      });
      // A conflict means the order changed since it was read (paid, or another run): leave it.
      if (res.ok) counts.expired += 1;
    });
  });

  await runStep("refund", async () => {
    const list = await listDueRefunds({ now, limit });
    await eachInRun("refund", list, async (order, at) => {
      const outcome = await executeRefund(order._id, at);
      if (outcome === "requested" || outcome === "processed") counts.refunded += 1;
      else if (outcome !== "not_due")
        console.info("reconcile refund", order._id.toHexString(), outcome);
    });
  });

  await runStep("poll", async () => {
    const list = await listRequestedRefunds({ requestedBefore: ago(REFUND_POLL_AFTER_MS), limit });
    await eachInRun("poll", list, async (order, at) => {
      const paymentId = order.payment.paymentId as string;
      const refundId = order.payment.refund?.id as string;
      // Stamped first, so a refund the gateway errors on also goes to the back of the queue.
      if (!(await stampRefundPolled({ orderId: order._id, refundId, now: at }))) return;
      const refund = await getDeps().payments.fetchRefund(paymentId, refundId);
      const settle =
        refund.status === "processed"
          ? markRefundProcessed
          : refund.status === "failed"
            ? releaseFailedRefund
            : null;
      if (settle && (await settle({ paymentId, refundId, now: at }))) counts.polled += 1;
    });
  });

  await runStep("sweep", async () => {
    const list = await listUnpaidCancels({
      cancelledAfter: ago(SWEEP_WINDOW_MS),
      sweptBefore: ago(SWEEP_GAP_MS),
      limit,
    });
    await eachInRun("sweep", list, async (order, at) => {
      // Claimed first, so an overlapping run skips it and an erroring order goes to the back.
      if (!(await stampSwept(order, at))) return;
      if ((await captureFromGateway(order, at)).includes("refunding")) counts.lateRefunds += 1;
    });
  });

  await runStep("holds", async () => {
    const list = await listStaleHolds({ heldBefore: ago(ON_HOLD_TTL_MS), limit });
    await eachInRun("holds", list, async (order, at) => {
      const res = await applyTransition({
        order,
        event: { type: "cancel", reason: "prescription_not_approved" },
        by: "system",
        actor: SYSTEM,
        now: at,
      });
      if (!res.ok) return;
      counts.holdsCancelled += 1;
      if (!res.effects.includes("refund")) return;
      const outcome = await executeRefund(order._id, getDeps().now());
      if (outcome !== "requested" && outcome !== "processed") {
        console.info("reconcile holds refund", order._id.toHexString(), outcome);
      }
    });
  });

  return counts;
}
