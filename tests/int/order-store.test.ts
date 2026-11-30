import { MongoServerError, ObjectId } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { withTransaction } from "@/server/db/transaction";
import { resetDepsForTests } from "@/server/deps";
import {
  findOrderByGatewayOrderId,
  findOrderByKey,
  findOrderForUser,
  getRxSnapshot,
  listOrdersForUser,
  ORDERS_COLLECTION,
  type OrderDoc,
} from "@/server/orders/orders";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder } from "../helpers/orders";

const AUDIT = "audit_logs";
let clock: ReturnType<typeof installClock>;

beforeAll(async () => {
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  clock = installClock("2026-11-29T05:00:00Z");
  await clearCollections(ORDERS_COLLECTION, PRESCRIPTIONS_COLLECTION, AUDIT);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const db = getDb;
const PAID_PREPAID: OrderDoc["payment"] = {
  method: "prepaid",
  status: "paid",
  gatewayOrderId: "order_test_1",
  paymentId: "pay_test_1",
  paidAt: new Date("2026-11-29T04:00:00Z"),
  codCollectedAt: null,
  refund: null,
};

describe("withTransaction", () => {
  it("leaves no document when the callback throws after an insert", async () => {
    await expect(
      withTransaction(async (session) => {
        await (await db()).collection("tx_probe").insertOne({ a: 1 }, { session });
        throw new Error("abort");
      }),
    ).rejects.toThrow("abort");
    expect(await (await db()).collection("tx_probe").countDocuments()).toBe(0);
  });

  it("returns the callback's value", async () => {
    expect(await withTransaction(async () => 42)).toBe(42);
  });
});

describe("reads", () => {
  it("finds by number only for the owner, by key and by gateway order id", async () => {
    const order = await seedOrder({ payment: PAID_PREPAID });
    expect(await findOrderForUser(order.number, order.userId)).toEqual(order);
    expect(await findOrderForUser(order.number, new ObjectId())).toBeNull();
    expect(await findOrderByKey(order.userId, order.idempotencyKey)).toEqual(order);
    expect(await findOrderByGatewayOrderId("order_test_1")).toEqual(order);
    expect(await findOrderByGatewayOrderId("order_other")).toBeNull();
  });

  it("lists a user's orders newest first", async () => {
    const userId = new ObjectId();
    const first = await seedOrder({ userId });
    clock.advance(1000);
    const second = await seedOrder({ userId });
    await seedOrder();
    expect((await listOrdersForUser(userId)).map((o) => o.number)).toEqual([
      second.number,
      first.number,
    ]);
  });

  it("snapshots the Rx: none attached is null, a missing record is rejected", async () => {
    expect(await getRxSnapshot(null)).toBeNull();
    expect(await getRxSnapshot(new ObjectId())).toEqual({
      status: "rejected",
      rxDate: null,
      validUntil: null,
    });
  });
});

describe("insertOrder", () => {
  it("refuses a new order whose rev is not 0", async () => {
    await expect(seedOrder({ rev: 1 })).rejects.toThrow(/rev 0/);
    expect(await (await db()).collection(ORDERS_COLLECTION).countDocuments()).toBe(0);
  });
});

describe("indexes", () => {
  const isDup = (e: unknown) => e instanceof MongoServerError && e.code === 11000;

  it("refuses a second order with the same (userId, idempotencyKey) or number", async () => {
    const order = await seedOrder();
    const sameKey = seedOrder({ userId: order.userId, idempotencyKey: order.idempotencyKey });
    await expect(sameKey).rejects.toSatisfy(isDup);
    await expect(seedOrder({ number: order.number })).rejects.toSatisfy(isDup);
  });

  it("allows many orders without a gateway order id, but not two with the same one", async () => {
    await seedOrder();
    await seedOrder();
    await seedOrder({ payment: PAID_PREPAID });
    await expect(seedOrder({ payment: PAID_PREPAID })).rejects.toSatisfy(isDup);
  });
});
