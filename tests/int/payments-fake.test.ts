import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all";
import { getDeps, resetDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import {
  FAKE_GATEWAY_COLLECTION,
  createFakePayments,
  signFakeWebhook,
  simulateFakePayment,
} from "@/server/providers/fake-payments";
import { GatewayError } from "@/server/providers/types";
import { startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { runGatewayContract } from "../helpers/payment-contract";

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

runGatewayContract("fake", async () => ({
  gateway: createFakePayments(),
  pay: (gatewayOrderId, amountPaise, outcome = "captured") =>
    simulateFakePayment({ gatewayOrderId, outcome, amountPaise }),
  signWebhook: signFakeWebhook,
  outcomes: ["captured", "authorized", "failed"],
  canPayOtherAmount: true,
}));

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

  it("does not accept a payment signature as a webhook signature", async () => {
    const gw = createFakePayments();
    const { gatewayOrderId } = await gw.createOrder({
      amountPaise: 100,
      receipt: "r-x",
      notes: {},
    });
    const { paymentId, signature } = await simulateFakePayment({
      gatewayOrderId,
      outcome: "captured",
    });
    expect(gw.verifyWebhookSignature(`${gatewayOrderId}|${paymentId}`, signature)).toBe(false);
  });

  it("records failed and authorized outcomes and refuses to refund them", async () => {
    const gw = createFakePayments();
    const { gatewayOrderId } = await gw.createOrder({
      amountPaise: 500,
      receipt: "r-f",
      notes: {},
    });
    const failed = await simulateFakePayment({ gatewayOrderId, outcome: "failed" });
    const authorized = await simulateFakePayment({ gatewayOrderId, outcome: "authorized" });
    expect((await gw.fetchPayment(failed.paymentId)).status).toBe("failed");
    expect((await gw.fetchPayment(authorized.paymentId)).status).toBe("authorized");
    expect(await gw.fetchOrderPayments(gatewayOrderId)).toHaveLength(2);
    await expect(
      gw.refund({ paymentId: failed.paymentId, amountPaise: 500, receipt: "r-f-1" }),
    ).rejects.toMatchObject({ code: "rejected" });
  });

  it("refunds the full captured amount only, and marks the payment refunded", async () => {
    const gw = createFakePayments();
    const { gatewayOrderId } = await gw.createOrder({
      amountPaise: 500,
      receipt: "r-r",
      notes: {},
    });
    const { paymentId } = await simulateFakePayment({ gatewayOrderId, outcome: "captured" });
    await expect(
      gw.refund({ paymentId, amountPaise: 501, receipt: "too-much" }),
    ).rejects.toBeInstanceOf(GatewayError);
    await expect(gw.refund({ paymentId, amountPaise: 300, receipt: "part" })).rejects.toMatchObject(
      {
        code: "rejected",
      },
    );
    await expect(
      gw.refund({ paymentId: "pay_nope", amountPaise: 1, receipt: "x" }),
    ).rejects.toMatchObject({ code: "not_found" });
    const refund = await gw.refund({ paymentId, amountPaise: 500, receipt: "full" });
    expect(refund.status).toBe("processed");
    expect((await gw.fetchPayment(paymentId)).status).toBe("refunded");
    // A repeat after the payment is already refunded still returns the first refund.
    expect(await gw.refund({ paymentId, amountPaise: 500, receipt: "full" })).toEqual(refund);
    await expect(gw.fetchRefund("pay_other", refund.refundId)).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("rejects a non-positive or fractional amount", async () => {
    const gw = createFakePayments();
    for (const amountPaise of [0, -5, 10.5]) {
      await expect(gw.createOrder({ amountPaise, receipt: "r", notes: {} })).rejects.toMatchObject({
        code: "rejected",
      });
    }
  });

  it("stores documents for 24 h under the expiresAt_ttl index", async () => {
    const gw = createFakePayments();
    const { gatewayOrderId } = await gw.createOrder({
      amountPaise: 100,
      receipt: "r-t",
      notes: {},
    });
    const db = await getDb();
    await ensureIndexes(db);
    const col = db.collection(FAKE_GATEWAY_COLLECTION);
    const idx = (await col.indexes()).find((i) => i.name === "expiresAt_ttl");
    expect(idx).toMatchObject({ key: { expiresAt: 1 }, expireAfterSeconds: 0 });
    const doc = await col.findOne({ _id: gatewayOrderId as never });
    expect(doc?.expiresAt.getTime() - doc?.createdAt.getTime()).toBe(24 * 60 * 60 * 1000);
  });

  it("registers no indexes where mocks are forbidden, so db:indexes skips it", async () => {
    useEnv({ VERCEL_ENV: "production" });
    vi.resetModules();
    const { getRegisteredIndexes } = await import("@/server/db/indexes");
    await import("@/server/providers/fake-payments");
    expect(getRegisteredIndexes(FAKE_GATEWAY_COLLECTION)).toEqual([]);
    vi.resetModules();
  });

  it("is refused in production, including its test helpers", async () => {
    useEnv({ VERCEL_ENV: "production" });
    expect(() => createFakePayments()).toThrow(/production/);
    expect(() => signFakeWebhook("{}")).toThrow(/production/);
    await expect(
      simulateFakePayment({ gatewayOrderId: "order_fake_x", outcome: "captured" }),
    ).rejects.toThrow(/production/);
  });
});
