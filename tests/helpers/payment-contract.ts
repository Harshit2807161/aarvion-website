import { describe, expect, it } from "vitest";
import { isPaid } from "../../src/server/payments/paid";
import { GatewayError, type PaymentGateway } from "../../src/server/providers/types";

export type PayOutcome = "captured" | "authorized" | "failed";

export type GatewayHarness = {
  gateway: PaymentGateway;
  /** Pays the order as the gateway's checkout would and returns what its callback carries. */
  pay(
    gatewayOrderId: string,
    amountPaise: number,
    outcome?: PayOutcome,
  ): Promise<{ paymentId: string; signature: string }>;
  /** Signs a webhook body the way the gateway does. */
  signWebhook(raw: string): string;
};

/**
 * The behaviour every `PaymentGateway` must show. The fake runs it in tests/int/payments-fake.test.ts;
 * the Razorpay adapter (O5) runs it with Razorpay mocked (MSW). Every case is mandatory: a harness
 * must be able to make a captured, an authorized and a failed payment, and one of another amount.
 */
export function runGatewayContract(name: string, setup: () => Promise<GatewayHarness>): void {
  describe(`PaymentGateway contract: ${name}`, () => {
    const order = async (h: GatewayHarness, receipt: string, amountPaise = 45_000) =>
      h.gateway.createOrder({ amountPaise, receipt, notes: { orderNumber: "AAR-2611-00001" } });

    it("createOrder returns the amount", async () => {
      const h = await setup();
      const created = await order(h, "rcpt-create");
      expect(created.amountPaise).toBe(45_000);
      expect(created.gatewayOrderId).toEqual(expect.any(String));
    });

    it("an unpaid order lists no payments", async () => {
      const h = await setup();
      const { gatewayOrderId } = await order(h, "rcpt-unpaid");
      expect(await h.gateway.fetchOrderPayments(gatewayOrderId)).toEqual([]);
    });

    it("a paid order lists one captured payment of that amount, and only that counts as paid", async () => {
      const h = await setup();
      const { gatewayOrderId } = await order(h, "rcpt-paid");
      const { paymentId } = await h.pay(gatewayOrderId, 45_000);
      const listed = await h.gateway.fetchOrderPayments(gatewayOrderId);
      expect(listed).toEqual([
        {
          id: paymentId,
          orderId: gatewayOrderId,
          amountPaise: 45_000,
          amountRefundedPaise: 0,
          status: "captured",
        },
      ]);
      expect(await h.gateway.fetchPayment(paymentId)).toEqual(listed[0]);
      expect(listed.some((p) => isPaid(p, 45_000))).toBe(true);
    });

    for (const outcome of ["authorized", "failed"] as const) {
      it(`a ${outcome} payment keeps that status and does not count as paid`, async () => {
        const h = await setup();
        const { gatewayOrderId } = await order(h, `rcpt-${outcome}`);
        const { paymentId } = await h.pay(gatewayOrderId, 45_000, outcome);
        const payment = await h.gateway.fetchPayment(paymentId);
        expect(payment.status).toBe(outcome);
        const listed = await h.gateway.fetchOrderPayments(gatewayOrderId);
        expect(listed.some((p) => isPaid(p, 45_000))).toBe(false);
        // Nothing was captured, so nothing can be refunded.
        const err = await h.gateway
          .refund({ paymentId, amountPaise: 45_000, receipt: `refund-${outcome}` })
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(GatewayError);
        expect((err as GatewayError).code).toBe("rejected");
      });
    }

    it("a captured payment of another amount does not count as paid", async () => {
      const h = await setup();
      const { gatewayOrderId } = await order(h, "rcpt-short");
      await h.pay(gatewayOrderId, 30_000);
      const listed = await h.gateway.fetchOrderPayments(gatewayOrderId);
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({ amountPaise: 30_000, status: "captured" });
      expect(listed.some((p) => isPaid(p, 45_000))).toBe(false);
    });

    it("verifies the right signature and refuses a changed, short, non-hex or swapped one", async () => {
      const h = await setup();
      const { gatewayOrderId } = await order(h, "rcpt-sig");
      const { paymentId, signature } = await h.pay(gatewayOrderId, 45_000);
      const check = (sig: string, orderId = gatewayOrderId, payId = paymentId) =>
        h.gateway.verifyPaymentSignature({ orderId, paymentId: payId, signature: sig });
      expect(check(signature)).toBe(true);
      const flipped = (signature[0] === "0" ? "1" : "0") + signature.slice(1);
      expect(check(flipped)).toBe(false);
      expect(check(signature.slice(0, -1))).toBe(false);
      // Lowercase hex only: one signature has one spelling.
      if (signature !== signature.toUpperCase()) expect(check(signature.toUpperCase())).toBe(false);
      expect(check("z".repeat(signature.length))).toBe(false);
      expect(check("")).toBe(false);
      // Bound to both ids: a valid signature fails for another order or another payment.
      const other = await order(h, "rcpt-sig-2");
      expect(check(signature, other.gatewayOrderId)).toBe(false);
      expect(check(signature, gatewayOrderId, `${paymentId}x`)).toBe(false);
    });

    it("verifies a webhook signature over the exact raw body, not re-serialised JSON", async () => {
      const h = await setup();
      const raw = '{ "event":"payment.captured",  "payload": {"id": "pay_1"} }';
      const reserialised = JSON.stringify(JSON.parse(raw));
      expect(reserialised).not.toBe(raw);
      const signature = h.signWebhook(raw);
      expect(h.gateway.verifyWebhookSignature(raw, signature)).toBe(true);
      expect(h.gateway.verifyWebhookSignature(reserialised, signature)).toBe(false);
      expect(h.gateway.verifyWebhookSignature(raw, h.signWebhook(reserialised))).toBe(false);
      expect(h.gateway.verifyWebhookSignature(raw, "not-hex")).toBe(false);
    });

    it("two refunds with one receipt return one refundId, and fetchRefund returns it", async () => {
      const h = await setup();
      const { gatewayOrderId } = await order(h, "rcpt-refund");
      const { paymentId } = await h.pay(gatewayOrderId, 45_000);
      const input = { paymentId, amountPaise: 45_000, receipt: "refund-rcpt-1" };
      const first = await h.gateway.refund(input);
      const second = await h.gateway.refund(input);
      expect(second.refundId).toBe(first.refundId);
      const fetched = await h.gateway.fetchRefund(paymentId, first.refundId);
      expect(fetched.refundId).toBe(first.refundId);
      // A refunded payment is no longer paid.
      const after = await h.gateway.fetchPayment(paymentId);
      expect(after.amountRefundedPaise).toBe(45_000);
      expect(isPaid(after, 45_000)).toBe(false);
      // A refund id belongs to its payment only.
      const err = await h.gateway.fetchRefund("pay_other", first.refundId).catch((e: unknown) => e);
      expect((err as GatewayError).code).toBe("not_found");
    });

    it("refuses a refund over the captured amount", async () => {
      const h = await setup();
      const { gatewayOrderId } = await order(h, "rcpt-over");
      const { paymentId } = await h.pay(gatewayOrderId, 45_000);
      const err = await h.gateway
        .refund({ paymentId, amountPaise: 45_001, receipt: "refund-over" })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(GatewayError);
      expect((err as GatewayError).code).toBe("rejected");
    });

    it("fetchPayment of an unknown id throws GatewayError not_found", async () => {
      const h = await setup();
      const err = await h.gateway.fetchPayment("pay_does_not_exist").catch((e: unknown) => e);
      expect(err).toBeInstanceOf(GatewayError);
      expect((err as GatewayError).code).toBe("not_found");
    });
  });
}
