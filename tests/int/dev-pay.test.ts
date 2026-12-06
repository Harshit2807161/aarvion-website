import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/dev/pay/route";
import { resetDepsForTests } from "@/server/deps";
import "@/server/db/register-all";
import { resetEnvForTests } from "@/server/env";
import {
  createFakePayments,
  FAKE_GATEWAY_COLLECTION,
  readFakeOrderAmount,
  signFakePayment,
} from "@/server/providers/fake-payments";
import { jsonPost } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";

beforeAll(async () => {
  await startMemoryReplSet();
}, 120_000);
afterAll(stopMemoryReplSet);
beforeEach(async () => {
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("MONGODB_DB", "");
  resetEnvForTests();
  resetDepsForTests();
  await clearCollections(FAKE_GATEWAY_COLLECTION);
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvForTests();
  resetDepsForTests();
});

const order = () =>
  createFakePayments().createOrder({ amountPaise: 477400, receipt: "AAR-2612-00042", notes: {} });
const req = (body: unknown, origin?: string | null) => jsonPost("/dev/pay", body, { origin });

describe("POST /dev/pay", () => {
  it("pays a fake gateway order and answers the id and signature Checkout.js would", async () => {
    const { gatewayOrderId } = await order();
    const res = await POST(req({ gatewayOrderId, outcome: "captured" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const { paymentId, signature } = await res.json();
    expect(signature).toBe(signFakePayment(gatewayOrderId, paymentId));
    const [paid] = await createFakePayments().fetchOrderPayments(gatewayOrderId);
    expect(paid).toMatchObject({ id: paymentId, amountPaise: 477400, status: "captured" });
  });

  it("records a failed payment for Fail", async () => {
    const { gatewayOrderId } = await order();
    const res = await POST(req({ gatewayOrderId, outcome: "failed" }));
    expect(res.status).toBe(200);
    const [failed] = await createFakePayments().fetchOrderPayments(gatewayOrderId);
    expect(failed?.status).toBe("failed");
  });

  it("404s an unknown gateway order and 400s any other outcome", async () => {
    expect(
      (await POST(req({ gatewayOrderId: "order_fake_nope", outcome: "captured" }))).status,
    ).toBe(404);
    const { gatewayOrderId } = await order();
    expect((await POST(req({ gatewayOrderId, outcome: "authorized" }))).status).toBe(400);
  });

  it("403s without an Origin", async () => {
    const { gatewayOrderId } = await order();
    const res = await POST(req({ gatewayOrderId, outcome: "captured" }, null));
    expect(res.status).toBe(403);
  });

  it("404s (Next notFound) on VERCEL_ENV=production", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    resetEnvForTests();
    await expect(POST(req({ gatewayOrderId: "x", outcome: "captured" }))).rejects.toMatchObject({
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
  });
});

describe("readFakeOrderAmount", () => {
  it("reads a fake gateway order's amount, or null for an unknown id", async () => {
    const { gatewayOrderId } = await order();
    expect(await readFakeOrderAmount(gatewayOrderId)).toBe(477400);
    expect(await readFakeOrderAmount("order_fake_nope")).toBeNull();
  });
});
