import { createHmac, randomBytes } from "node:crypto";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { isPaid } from "@/server/payments/paid";
import { createRazorpay } from "@/server/providers/razorpay";
import { runGatewayContract } from "../helpers/payment-contract";
import {
  msPay,
  newRazorpayState,
  razorpayHandlers,
  type RazorpayState,
} from "../helpers/razorpay-msw";

const hex = (n: number) => randomBytes(n).toString("hex");
const keyId = `rzp_test_${hex(7)}`;
const keySecret = hex(16);
const webhookSecret = hex(16);
const env = {
  RAZORPAY_KEY_ID: keyId,
  RAZORPAY_KEY_SECRET: keySecret,
  RAZORPAY_WEBHOOK_SECRET: webhookSecret,
};

let state: RazorpayState;
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterAll(() => server.close());
beforeEach(() => {
  state = newRazorpayState(keyId, keySecret);
  server.use(...razorpayHandlers(state));
});
afterEach(() => {
  server.resetHandlers();
});

const gatewayOf = () => createRazorpay(env as never);

runGatewayContract("razorpay", async () => {
  state = newRazorpayState(keyId, keySecret);
  server.use(...razorpayHandlers(state));
  const gateway = gatewayOf();
  return {
    gateway,
    pay: async (gatewayOrderId, amountPaise, outcome = "captured") =>
      msPay(state, gatewayOrderId, amountPaise, outcome),
    signWebhook: (raw) => createHmac("sha256", webhookSecret).update(raw).digest("hex"),
  };
});

describe("Razorpay signature formats (known answers)", () => {
  // Fixed, obviously fake inputs. The digests were computed with `openssl dgst -sha256 -hmac`,
  // and are recomputed here with node:crypto, so neither depends on the adapter's own code.
  const fakeKeySecret = "fake_test_key_secret_0123456789";
  const fakeWebhookSecret = "fake_test_webhook_secret_0123456";
  const orderId = "order_IluGWxBm9U8zJ8";
  const paymentId = "pay_IH4NVgf4Dreq1l";
  const paymentSig = "ced0881ff2d1a6bb12affad956fc35f0875f74e60d5180ea4b6d977c9d68f75c";
  const rawBody =
    '{"event":"payment.captured","payload":{"payment":{"entity":{"id":"pay_IH4NVgf4Dreq1l"}}}}';
  const webhookSig = "df281d3e8ba15fc4f32de70f67596d5622ecce1e307858e72db45aeb4b8c99e2";
  const gw = createRazorpay({
    RAZORPAY_KEY_ID: "rzp_test_FAKEFAKEFAKE00",
    RAZORPAY_KEY_SECRET: fakeKeySecret,
    RAZORPAY_WEBHOOK_SECRET: fakeWebhookSecret,
  } as never);

  it("the digests are the published formats", () => {
    expect(
      createHmac("sha256", fakeKeySecret).update(`${orderId}|${paymentId}`).digest("hex"),
    ).toBe(paymentSig);
    expect(createHmac("sha256", fakeWebhookSecret).update(rawBody).digest("hex")).toBe(webhookSig);
  });

  it("verifies HMAC-SHA256(key_secret, order_id|payment_id) in lowercase hex", () => {
    const check = (signature: string, o = orderId, p = paymentId) =>
      gw.verifyPaymentSignature({ orderId: o, paymentId: p, signature });
    expect(check(paymentSig)).toBe(true);
    expect(check(paymentSig.toUpperCase())).toBe(false);
    expect(check(paymentSig, paymentId, orderId)).toBe(false);
    // The webhook digest is not a payment signature.
    expect(check(webhookSig)).toBe(false);
  });

  it("verifies HMAC-SHA256(webhook_secret, rawBody) over the exact bytes", () => {
    expect(gw.verifyWebhookSignature(rawBody, webhookSig)).toBe(true);
    expect(gw.verifyWebhookSignature(`${rawBody} `, webhookSig)).toBe(false);
    expect(gw.verifyWebhookSignature(rawBody, webhookSig.toUpperCase())).toBe(false);
    expect(gw.verifyWebhookSignature(rawBody, paymentSig)).toBe(false);
  });
});

describe("Razorpay refunds and partial refunds", () => {
  const paid = async (receipt = "r") => {
    const gw = gatewayOf();
    const { gatewayOrderId } = await gw.createOrder({ amountPaise: 45_000, receipt, notes: {} });
    return { gw, ...msPay(state, gatewayOrderId, 45_000) };
  };
  const posts = () => state.calls.filter((c) => c.method === "POST").length;

  it("returns a processed or pending refund with that receipt without a POST", async () => {
    const { gw, paymentId } = await paid();
    for (const status of ["processed", "pending"] as const) {
      state.refunds.clear();
      state.refunds.set("rfnd_E", {
        id: "rfnd_E",
        payment_id: paymentId,
        amount: 45_000,
        receipt: "rf_AAR-2611-00001",
        status,
      });
      state.calls.length = 0;
      const input = { paymentId, amountPaise: 45_000, receipt: "rf_AAR-2611-00001" };
      expect(await gw.refund(input)).toEqual({ refundId: "rfnd_E", status });
      expect(posts()).toBe(0);
    }
  });

  it("retries a failed refund under a numbered receipt, once, and then repeats find it", async () => {
    const { gw, paymentId } = await paid();
    state.refunds.set("rfnd_F", {
      id: "rfnd_F",
      payment_id: paymentId,
      amount: 45_000,
      receipt: "rf_AAR-2611-00001",
      status: "failed",
    });
    state.calls.length = 0;
    const input = { paymentId, amountPaise: 45_000, receipt: "rf_AAR-2611-00001" };
    const retry = await gw.refund(input);
    expect(retry.refundId).not.toBe("rfnd_F");
    expect(posts()).toBe(1);
    expect(state.refunds.get(retry.refundId)?.receipt).toBe("rf_AAR-2611-00001_2");
    expect(await gw.refund(input)).toEqual(retry);
    expect(posts()).toBe(1);
    // That one fails too: the next retry is `_3`.
    state.refunds.get(retry.refundId)!.status = "failed";
    state.payments.get(paymentId)!.status = "captured";
    const third = await gw.refund(input);
    expect(state.refunds.get(third.refundId)?.receipt).toBe("rf_AAR-2611-00001_3");
  });

  it("refuses a non-positive or fractional refund amount before any request", async () => {
    const { gw, paymentId } = await paid();
    state.calls.length = 0;
    for (const amountPaise of [0, -1, 450.5]) {
      await expect(gw.refund({ paymentId, amountPaise, receipt: "r" })).rejects.toMatchObject({
        code: "rejected",
      });
    }
    expect(state.calls).toEqual([]);
  });

  it("does not count a partly refunded captured payment as paid", async () => {
    const { gw, paymentId } = await paid();
    state.refunds.set("rfnd_P", {
      id: "rfnd_P",
      payment_id: paymentId,
      amount: 100,
      receipt: "dashboard",
      status: "processed",
    });
    const payment = await gw.fetchPayment(paymentId);
    expect(payment).toMatchObject({ status: "captured", amountRefundedPaise: 100 });
    expect(isPaid(payment, 45_000)).toBe(false);
  });
});
