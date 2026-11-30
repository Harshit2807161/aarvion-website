import { getDeps } from "../deps.ts";
import { GatewayError } from "../providers/types.ts";
import { listPendingPayments, type OrderDoc } from "./orders.ts";
import { capturePayment, type CaptureOutcome } from "./payment.ts";
import { CAPTURE_CHECK_AFTER_MS } from "./rules.ts";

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

/** How many orders each step changed in this run. */
export type ReconcileCounts = { captured: number };

const errorName = (e: unknown): string =>
  e instanceof GatewayError ? `${e.name}:${e.code}` : e instanceof Error ? e.name : "unknown";

/** Runs `act` on each order with a fresh clock; an error is logged and skips only that order. */
async function each(
  step: string,
  list: readonly OrderDoc[],
  act: (order: OrderDoc, at: Date) => Promise<void>,
): Promise<void> {
  for (const order of list) {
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
  const payments = await getDeps().payments.fetchOrderPayments(gatewayOrderId);
  const outcomes: CaptureOutcome[] = [];
  for (const p of payments) {
    if (p.status !== "captured") continue;
    outcomes.push(await capturePayment({ order, paymentId: p.id, source: "reconcile", now: at }));
  }
  return outcomes;
}

/**
 * One reconcile run, steps in order:
 * 1. capture: a prepaid `pending_payment` order with a gateway order, created at least
 *    `CAPTURE_CHECK_AFTER_MS` (15 min) ago, whose gateway order has a captured payment
 *    (`captured` counts the orders placed).
 */
export async function reconcile(now: Date): Promise<ReconcileCounts> {
  const counts: ReconcileCounts = { captured: 0 };
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const limit = RECONCILE_BATCH;

  await step("capture", async () => {
    const list = await listPendingPayments({
      createdBefore: ago(CAPTURE_CHECK_AFTER_MS),
      withGatewayOrder: true,
      limit,
    });
    await each("capture", list, async (order, at) => {
      if ((await captureFromGateway(order, at)).includes("placed")) counts.captured += 1;
    });
  });

  return counts;
}
