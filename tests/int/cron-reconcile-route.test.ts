import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, maxDuration } from "@/app/api/cron/reconcile/route";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests } from "@/server/deps";
import { ORDERS_COLLECTION, type OrderDoc } from "@/server/orders/orders";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder } from "../helpers/orders";

/** `GET /api/cron/reconcile` (Task O13): Vercel Cron's Bearer secret, then one reconcile run. */
let secret: string;

beforeAll(async () => {
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  delete process.env.CRON_SECRET;
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  resetDepsForTests();
  vi.restoreAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  installClock("2026-11-30T06:00:00Z");
  secret = randomBytes(32).toString("hex");
  process.env.CRON_SECRET = secret;
  await clearCollections(ORDERS_COLLECTION, PRESCRIPTIONS_COLLECTION, "audit_logs");
});

const call = (authorization?: string) =>
  GET(
    new Request("http://localhost:3000/api/cron/reconcile", {
      headers: authorization === undefined ? {} : { authorization },
    }),
  );

/** A prepaid order with no gateway order, left unpaid for 61 minutes. */
async function unpaidOrder(): Promise<OrderDoc> {
  const createdAt = new Date(Date.parse("2026-11-30T06:00:00Z") - 61 * 60_000);
  const order = await seedOrder({ status: "pending_payment", createdAt, updatedAt: createdAt });
  const payment = { ...order.payment, method: "prepaid" as const };
  await (
    await getDb()
  )
    .collection<OrderDoc>(ORDERS_COLLECTION)
    .updateOne({ _id: order._id }, { $set: { payment } });
  return order;
}
const statusOf = async (o: OrderDoc) =>
  (await (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION).findOne({ _id: o._id }))!.status;

describe("GET /api/cron/reconcile", () => {
  it("allows 60 seconds, the six step budgets", () => {
    expect(maxDuration).toBe(60);
  });

  it("runs reconcile for the right Bearer secret and answers its counts, uncached", async () => {
    const order = await unpaidOrder();
    const res = await call(`Bearer ${secret}`);

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      captured: 0,
      expired: 1,
      refunded: 0,
      polled: 0,
      lateRefunds: 0,
      holdsCancelled: 0,
    });
    expect(await statusOf(order)).toBe("cancelled");
  });

  it.each([
    ["no header", undefined],
    ["a wrong secret", `Bearer ${randomBytes(32).toString("hex")}`],
    ["the secret without Bearer", "SECRET"],
    ["a lowercase scheme", "bearer SECRET"],
    ["the secret plus one character", "Bearer SECRETx"],
  ])("answers 401 unauthorized to %s and changes nothing", async (_name, header) => {
    const order = await unpaidOrder();
    const res = await call(header?.replace("SECRET", secret));

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
    expect(await statusOf(order)).toBe("pending_payment");
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["shorter than 32 characters", "x".repeat(31)],
  ])("refuses with 500 server_misconfigured when CRON_SECRET is %s", async (_name, value) => {
    const order = await unpaidOrder();
    if (value === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = value;
    const res = await call(`Bearer ${value ?? ""}`);

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "server_misconfigured" });
    expect(await statusOf(order)).toBe("pending_payment");
  });
});
