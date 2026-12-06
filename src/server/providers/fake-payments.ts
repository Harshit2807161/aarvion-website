import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { getDb } from "../db/client.ts";
import { registerIndexes } from "../db/indexes.ts";
import { getEnv } from "../env.ts";
import { isMockForbidden } from "./guard.ts";
import {
  GatewayError,
  type GatewayPayment,
  type GatewayRefund,
  type PaymentGateway,
} from "./types.ts";

export const FAKE_GATEWAY_COLLECTION = "dev_fake_gateway";
const TTL_MS = 24 * 60 * 60 * 1000;

// `ensureIndexes` skips every `dev_*` collection where mocks are forbidden (db/indexes.ts).
registerIndexes(FAKE_GATEWAY_COLLECTION, [
  { key: { expiresAt: 1 }, name: "expiresAt_ttl", expireAfterSeconds: 0 },
  { key: { type: 1, orderId: 1, createdAt: 1 }, name: "type_1_orderId_1_createdAt_1" },
]);

type Base = { _id: string; createdAt: Date; expiresAt: Date };
type OrderDoc = Base & {
  type: "order";
  amountPaise: number;
  receipt: string;
  notes: Record<string, string>;
};
type PaymentDoc = Base & {
  type: "payment";
  orderId: string;
  amountPaise: number;
  status: GatewayPayment["status"];
};
type RefundDoc = Base & {
  type: "refund";
  paymentId: string;
  receipt: string;
  amountPaise: number;
  status: GatewayRefund["status"];
};

// Used when FAKE_PAYMENTS_SECRET is unset: signatures from one process are never valid in another.
let processSecret: Buffer | undefined;

function secret(): Buffer | string {
  const configured = getEnv().FAKE_PAYMENTS_SECRET;
  if (configured) return configured;
  processSecret ??= randomBytes(32);
  return processSecret;
}

/** Payment and webhook signatures use separate keys, so one can never stand in for the other. */
function sign(purpose: "payment" | "webhook", message: string): string {
  const key = createHmac("sha256", secret()).update(purpose).digest();
  return createHmac("sha256", key).update(message).digest("hex");
}

function matches(expectedHex: string, given: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(given)) return false;
  return timingSafeEqual(Buffer.from(expectedHex, "hex"), Buffer.from(given, "hex"));
}

function assertAllowed(): void {
  if (isMockForbidden()) throw new Error("The fake payment gateway is not available in production");
}

/** Valid signature for the fake gateway; tests use it to simulate a successful checkout. */
export function signFakePayment(orderId: string, paymentId: string): string {
  assertAllowed();
  return sign("payment", `${orderId}|${paymentId}`);
}

/** Dev and test only: signs a webhook body exactly as received, like Razorpay's `X-Razorpay-Signature`. */
export function signFakeWebhook(rawBody: string): string {
  assertAllowed();
  return sign("webhook", rawBody);
}

async function docs() {
  const db = await getDb();
  return {
    orders: db.collection<OrderDoc>(FAKE_GATEWAY_COLLECTION),
    payments: db.collection<PaymentDoc>(FAKE_GATEWAY_COLLECTION),
    refunds: db.collection<RefundDoc>(FAKE_GATEWAY_COLLECTION),
  };
}

function stamp(): { createdAt: Date; expiresAt: Date } {
  const createdAt = new Date();
  return { createdAt, expiresAt: new Date(createdAt.getTime() + TTL_MS) };
}

const toPayment = (d: PaymentDoc): GatewayPayment => ({
  id: d._id,
  orderId: d.orderId,
  amountPaise: d.amountPaise,
  // The fake only refunds in full.
  amountRefundedPaise: d.status === "refunded" ? d.amountPaise : 0,
  status: d.status,
});

const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 128;

/**
 * Dev and test only. Records a payment against a fake order, as the browser checkout would, and
 * returns the signature the gateway's callback carries. `amountPaise` defaults to the order's.
 */
export async function simulateFakePayment(i: {
  gatewayOrderId: string;
  outcome: "captured" | "failed" | "authorized";
  amountPaise?: number;
}): Promise<{ paymentId: string; signature: string }> {
  assertAllowed();
  const { orders, payments } = await docs();
  const order = isId(i.gatewayOrderId)
    ? await orders.findOne({ _id: i.gatewayOrderId, type: "order" })
    : null;
  if (!order) throw new GatewayError("not_found");
  const paymentId = `pay_fake_${randomUUID()}`;
  await payments.insertOne({
    _id: paymentId,
    type: "payment",
    orderId: order._id,
    amountPaise: i.amountPaise ?? order.amountPaise,
    status: i.outcome,
    ...stamp(),
  });
  return { paymentId, signature: signFakePayment(order._id, paymentId) };
}

/** Dev only (`/dev/pay`): a fake gateway order's amount, or null when there is no such order. */
export async function readFakeOrderAmount(gatewayOrderId: string): Promise<number | null> {
  assertAllowed();
  if (!isId(gatewayOrderId)) return null;
  const { orders } = await docs();
  const order = await orders.findOne({ _id: gatewayOrderId, type: "order" });
  return order ? order.amountPaise : null;
}

export function createFakePayments(): PaymentGateway {
  assertAllowed();
  return {
    kind: "fake",
    publicKeyId: "fake",
    async createOrder({ amountPaise, receipt, notes }) {
      if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0)
        throw new GatewayError("rejected");
      const { orders } = await docs();
      const gatewayOrderId = `order_fake_${randomUUID()}`;
      await orders.insertOne({
        _id: gatewayOrderId,
        type: "order",
        amountPaise,
        receipt,
        notes,
        ...stamp(),
      });
      return { gatewayOrderId, amountPaise };
    },
    async fetchPayment(id) {
      const { payments } = await docs();
      const hit = isId(id) ? await payments.findOne({ _id: id, type: "payment" }) : null;
      if (!hit) throw new GatewayError("not_found");
      return toPayment(hit);
    },
    async fetchOrderPayments(gatewayOrderId) {
      if (!isId(gatewayOrderId)) return [];
      const { payments } = await docs();
      const hits = await payments
        .find({ type: "payment", orderId: gatewayOrderId })
        .sort({ createdAt: 1, _id: 1 })
        .toArray();
      return hits.map(toPayment);
    },
    verifyPaymentSignature({ orderId, paymentId, signature }) {
      return matches(sign("payment", `${orderId}|${paymentId}`), signature);
    },
    verifyWebhookSignature(rawBody, signature) {
      return matches(sign("webhook", rawBody), signature);
    },
    async refund({ paymentId, amountPaise, receipt }) {
      const { payments, refunds } = await docs();
      // The id is derived from (paymentId, receipt), so a repeat or a concurrent call hits E11000
      // or the existing row and returns the first refund.
      const refundId = `rfnd_fake_${createHash("sha256").update(`${paymentId}|${receipt}`).digest("hex").slice(0, 24)}`;
      const existing = await refunds.findOne({ _id: refundId, type: "refund" });
      if (existing) return { refundId, status: existing.status };
      const payment = isId(paymentId)
        ? await payments.findOne({ _id: paymentId, type: "payment" })
        : null;
      if (!payment) throw new GatewayError("not_found");
      if (
        payment.status !== "captured" ||
        !Number.isSafeInteger(amountPaise) ||
        amountPaise <= 0 ||
        amountPaise !== payment.amountPaise
      ) {
        throw new GatewayError("rejected");
      }
      const res = await refunds.updateOne(
        { _id: refundId },
        {
          $setOnInsert: {
            type: "refund",
            paymentId,
            receipt,
            amountPaise,
            status: "processed",
            ...stamp(),
          },
        },
        { upsert: true },
      );
      if (res.upsertedCount === 1) {
        await payments.updateOne(
          { _id: paymentId, status: "captured" },
          { $set: { status: "refunded" } },
        );
      }
      return { refundId, status: "processed" };
    },
    async fetchRefund(paymentId, refundId) {
      const { refunds } = await docs();
      const hit = isId(refundId) ? await refunds.findOne({ _id: refundId, type: "refund" }) : null;
      if (!hit || hit.paymentId !== paymentId) throw new GatewayError("not_found");
      return { refundId: hit._id, status: hit.status };
    },
  };
}
