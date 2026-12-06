import { z } from "zod";
import { appendAudit } from "../audit.ts";
import { findOrderByGatewayOrderId } from "../orders/orders.ts";
import { capturePayment } from "../orders/payment.ts";
import { markRefundProcessed, releaseFailedRefund } from "../orders/refunds.ts";
import { log } from "../log.ts";

/**
 * The Razorpay webhook's event handler (O12), called by `POST /api/payments/webhook` only after
 * the signature over the raw body verified and the event was claimed (`webhook-events.ts`). It
 * reads ids only, never an amount or a status: a capture always fetches the payment afresh
 * (`capturePayment`), and the refund paths match the order's own pending refund. Every handler
 * is idempotent, so a replay older than the dedupe window is harmless. Logs carry ids only.
 */

const paymentId = z.string().regex(/^pay_[A-Za-z0-9_-]{1,60}$/);
const refundId = z.string().regex(/^rfnd_[A-Za-z0-9_-]{1,60}$/);
const gatewayOrderId = z.string().regex(/^order_[A-Za-z0-9_-]{1,60}$/);

/** A payment event's ids. `order_id` is null for a payment made outside an order (not ours). */
const PaymentPayload = z.object({
  payment: z.object({
    entity: z.object({ id: paymentId, order_id: gatewayOrderId.nullable() }),
  }),
});
const RefundPayload = z.object({
  refund: z.object({ entity: z.object({ id: refundId, payment_id: paymentId }) }),
});

/** The handled events; unknown keys are stripped, so nothing else in the body is ever read. */
const RazorpayEvent = z.discriminatedUnion("event", [
  z.object({ event: z.literal("payment.captured"), payload: PaymentPayload }),
  z.object({ event: z.literal("order.paid"), payload: PaymentPayload }),
  z.object({ event: z.literal("payment.failed"), payload: PaymentPayload }),
  z.object({ event: z.literal("refund.processed"), payload: RefundPayload }),
  z.object({ event: z.literal("refund.failed"), payload: RefundPayload }),
]);
type RazorpayEvent = z.infer<typeof RazorpayEvent>;

/**
 * A signed event this handler cannot read (a handled event whose ids do not match the gateway's
 * patterns, or a body that is not JSON). The route stores it as `rejected` and answers 200, so
 * Razorpay does not retry it (a failing endpoint gets disabled). Its message is fixed: never body
 * text.
 */
export class MalformedEventError extends Error {
  constructor() {
    super("malformed webhook event");
    this.name = "MalformedEventError";
  }
}

export const HANDLED_EVENTS: ReadonlySet<string> = new Set(
  RazorpayEvent.options.map((o) => o.shape.event.value),
);

/**
 * Handles one verified Razorpay event:
 * - `payment.captured`, `order.paid` → `capturePayment(source "webhook")` on the order of the
 *   payment's gateway order (both events for one payment apply it once);
 * - `payment.failed` → one `payment.failed` audit row per (order, payment), nothing else;
 * - `refund.processed` → `markRefundProcessed`; `refund.failed` → `releaseFailedRefund` (the cron
 *   asks again); a false from either means "not recorded yet" (not the order's pending refund),
 *   not an error, and the cron's poll settles it;
 * - any other event, or a body that is not an event, → nothing.
 *
 * A payment of a gateway order that is not ours is ignored. A handled event whose ids do not
 * parse throws `MalformedEventError` (the route stores it `rejected` and answers 200); any other
 * error, such as a `GatewayError` from the capture's fetch, is rethrown so Razorpay retries.
 */
export async function handleRazorpayEvent(payload: unknown, now: Date): Promise<void> {
  if (!isRecord(payload) || typeof payload.event !== "string") return;
  if (!HANDLED_EVENTS.has(payload.event)) return;
  const parsed = RazorpayEvent.safeParse(payload);
  if (!parsed.success) throw new MalformedEventError();
  const ev: RazorpayEvent = parsed.data;
  switch (ev.event) {
    case "payment.captured":
    case "order.paid":
    case "payment.failed": {
      const { id, order_id } = ev.payload.payment.entity;
      const order = order_id === null ? null : await findOrderByGatewayOrderId(order_id);
      if (!order) {
        log.info("webhook payment without our order", { webhookEvent: ev.event, paymentId: id });
        return;
      }
      const orderId = order._id.toHexString();
      if (ev.event === "payment.failed") {
        await appendAudit({
          at: now,
          action: "payment.failed",
          actor: { type: "system" },
          target: { type: "order", id: orderId },
          meta: { paymentId: id },
          dedupeKey: `payment.failed:${orderId}:${id}`,
        });
        return;
      }
      const outcome = await capturePayment({ order, paymentId: id, source: "webhook", now });
      log.info("webhook capture", { orderId, paymentId: id, outcome });
      return;
    }
    case "refund.processed":
    case "refund.failed": {
      const { id, payment_id } = ev.payload.refund.entity;
      const refund = { paymentId: payment_id, refundId: id, now };
      const recorded =
        ev.event === "refund.processed"
          ? await markRefundProcessed(refund)
          : await releaseFailedRefund(refund);
      if (!recorded)
        log.info("webhook refund not recorded yet", { webhookEvent: ev.event, refundId: id });
      return;
    }
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
