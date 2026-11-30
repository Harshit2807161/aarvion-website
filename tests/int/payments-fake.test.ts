import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import "@/server/db/register-all";
import { getDeps, resetDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import {
  createFakePayments,
  signFakeWebhook,
  simulateFakePayment,
} from "@/server/providers/fake-payments";
import { startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";

beforeAll(async () => {
  resetDepsForTests();
  await startMemoryReplSet();
}, 120_000);
afterAll(stopMemoryReplSet);
afterEach(() => {
  delete process.env.FAKE_PAYMENTS_SECRET;
  delete process.env.VERCEL_ENV;
  resetEnvForTests();
});

const useEnv = (vars: Record<string, string>) => {
  Object.assign(process.env, vars);
  resetEnvForTests();
};

describe("fake gateway", () => {
  it("keeps its state across resetDepsForTests and a second instance", async () => {
    const first = createFakePayments();
    const { gatewayOrderId } = await first.createOrder({
      amountPaise: 9_900,
      receipt: "r-persist",
      notes: {},
    });
    const { paymentId, signature } = await simulateFakePayment({
      gatewayOrderId,
      outcome: "captured",
    });
    resetDepsForTests();
    const second = createFakePayments();
    expect(await second.fetchPayment(paymentId)).toMatchObject({
      orderId: gatewayOrderId,
      amountPaise: 9_900,
      status: "captured",
    });
    expect(second.verifyPaymentSignature({ orderId: gatewayOrderId, paymentId, signature })).toBe(
      true,
    );
    expect(getDeps().payments.kind).toBe("fake");
  });

  it("verifies across instances only while FAKE_PAYMENTS_SECRET is the same", async () => {
    useEnv({ FAKE_PAYMENTS_SECRET: randomBytes(24).toString("hex") });
    const a = createFakePayments();
    const b = createFakePayments();
    const { gatewayOrderId } = await a.createOrder({ amountPaise: 100, receipt: "r-s", notes: {} });
    const { paymentId, signature } = await simulateFakePayment({
      gatewayOrderId,
      outcome: "captured",
    });
    const input = { orderId: gatewayOrderId, paymentId, signature };
    expect(b.verifyPaymentSignature(input)).toBe(true);
    expect(b.verifyWebhookSignature("{}", signFakeWebhook("{}"))).toBe(true);
    useEnv({ FAKE_PAYMENTS_SECRET: randomBytes(24).toString("hex") });
    expect(b.verifyPaymentSignature(input)).toBe(false);
  });
});
