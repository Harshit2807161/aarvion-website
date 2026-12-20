import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { getDeps, resetDepsForTests, setDepsForTests } from "@/server/deps";
import { ORDERS_COLLECTION, type OrderDoc } from "@/server/orders/orders";
import { ensureGatewayOrder } from "@/server/orders/place";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import { createFakePayments, FAKE_GATEWAY_COLLECTION } from "@/server/providers/fake-payments";
import { nonePayments } from "@/server/providers/none-payments";
import { GatewayError } from "@/server/providers/types";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder } from "../helpers/orders";

/** ensureGatewayOrder: the gateway order behind a prepaid order's payment, created once. */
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
  resetDepsForTests();
  clock = installClock("2026-11-27T06:00:00Z");
  setDepsForTests({ payments: createFakePayments() });
  await clearCollections(ORDERS_COLLECTION, PRESCRIPTIONS_COLLECTION, FAKE_GATEWAY_COLLECTION);
});

const prepaid = (o: Partial<OrderDoc> = {}) =>
  seedOrder({
    status: "pending_payment",
    payment: {
      method: "prepaid",
      status: "pending",
      gatewayOrderId: null,
      paymentId: null,
      paidAt: null,
      codCollectedAt: null,
      refund: null,
    },
    ...o,
  });
const reread = async (o: OrderDoc) =>
  (await (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION).findOne({ _id: o._id }))!;
const spyCreate = () => vi.spyOn(getDeps().payments, "createOrder");

describe("ensureGatewayOrder", () => {
  it("creates a gateway order for the payable, receipted with the order number, and stores its id", async () => {
    const order = await prepaid();
    const res = await ensureGatewayOrder(order, clock.now());
    expect(res).toEqual({
      ok: true,
      handoff: {
        gatewayOrderId: expect.stringMatching(/^order_fake_/),
        amountPaise: 170800,
        keyId: "fake",
        number: order.number,
      },
    });
    const id = res.ok ? res.handoff.gatewayOrderId : "";
    expect(await reread(order)).toMatchObject({
      payment: { gatewayOrderId: id },
      rev: 1,
      updatedAt: clock.now(),
    });
    const gw = await (
      await getDb()
    )
      .collection(FAKE_GATEWAY_COLLECTION)
      .findOne({ _id: id as never });
    expect(gw).toMatchObject({
      amountPaise: 170800,
      receipt: order.number,
      notes: { orderId: order._id.toHexString() },
    });
  });

  it("reuses a stored gateway order without calling the gateway", async () => {
    const order = await prepaid();
    const first = await ensureGatewayOrder(order, clock.now());
    const create = spyCreate();
    const again = await ensureGatewayOrder(await reread(order), clock.now());
    expect(again).toEqual(first);
    expect(create).not.toHaveBeenCalled();
  });

  it("two concurrent calls on one order store one id and both hand off that id", async () => {
    const order = await prepaid();
    const [a, b] = await Promise.all([
      ensureGatewayOrder(order, clock.now()),
      ensureGatewayOrder(order, clock.now()),
    ]);
    const stored = (await reread(order)).payment.gatewayOrderId;
    expect(stored).toMatch(/^order_fake_/);
    expect(a).toEqual({ ok: true, handoff: expect.objectContaining({ gatewayOrderId: stored }) });
    expect(b).toEqual(a);
    expect((await reread(order)).rev).toBe(1);
  });

  it("is not_payable for a COD order, a prepaid order past pending_payment, or one cancelled meanwhile", async () => {
    const create = spyCreate();
    expect(await ensureGatewayOrder(await seedOrder(), clock.now())).toEqual({
      ok: false,
      error: "not_payable",
    });
    const paid = await prepaid({ status: "placed" });
    expect(await ensureGatewayOrder(paid, clock.now())).toEqual({
      ok: false,
      error: "not_payable",
    });
    expect(create).not.toHaveBeenCalled();
    // Read while pending_payment, cancelled by the cron before the id is stored: nothing is linked.
    const order = await prepaid();
    await (
      await getDb()
    )
      .collection(ORDERS_COLLECTION)
      .updateOne({ _id: order._id }, { $set: { status: "cancelled" }, $inc: { rev: 1 } });
    expect(await ensureGatewayOrder(order, clock.now())).toEqual({
      ok: false,
      error: "not_payable",
    });
    expect((await reread(order)).payment.gatewayOrderId).toBeNull();
  });

  it("is gateway_unavailable when the gateway fails or payments are off, and stores nothing", async () => {
    const order = await prepaid();
    spyCreate().mockRejectedValueOnce(new GatewayError("unavailable"));
    expect(await ensureGatewayOrder(order, clock.now())).toEqual({
      ok: false,
      error: "gateway_unavailable",
    });
    setDepsForTests({ payments: nonePayments });
    expect(await ensureGatewayOrder(order, clock.now())).toEqual({
      ok: false,
      error: "gateway_unavailable",
    });
    expect(await reread(order)).toMatchObject({ payment: { gatewayOrderId: null }, rev: 0 });
  });

  it("rethrows an error that is not a gateway failure", async () => {
    const order = await prepaid();
    spyCreate().mockRejectedValueOnce(new TypeError("bug"));
    await expect(ensureGatewayOrder(order, clock.now())).rejects.toThrow("bug");
  });
});
