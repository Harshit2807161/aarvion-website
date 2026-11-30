import { describe, expect, it } from "vitest";
import { nonePayments } from "./none-payments.ts";
import { GatewayError } from "./types.ts";

describe("the none gateway", () => {
  it("is not a gateway: no key, and every call rejects with payments_disabled", async () => {
    expect(nonePayments.kind).toBe("none");
    expect(nonePayments.publicKeyId).toBeNull();
    const calls = [
      () => nonePayments.createOrder({ amountPaise: 100, receipt: "r", notes: {} }),
      () => nonePayments.fetchPayment("pay_1"),
      () => nonePayments.fetchOrderPayments("order_1"),
      () => nonePayments.refund({ paymentId: "pay_1", amountPaise: 100, receipt: "r" }),
      () => nonePayments.fetchRefund("pay_1", "rfnd_1"),
    ];
    for (const call of calls) {
      await expect(call()).rejects.toEqual(new GatewayError("payments_disabled"));
    }
  });
  it("verifies no signature, whatever it looks like", () => {
    const sig = "0".repeat(64);
    expect(
      nonePayments.verifyPaymentSignature({ orderId: "o", paymentId: "p", signature: sig }),
    ).toBe(false);
    expect(nonePayments.verifyWebhookSignature("{}", sig)).toBe(false);
  });
});
