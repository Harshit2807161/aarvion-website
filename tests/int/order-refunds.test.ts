import { ObjectId } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditEntry } from "@/server/audit";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import { ORDERS_COLLECTION, type OrderDoc } from "@/server/orders/orders";
import { executeRefund, REFUND_CLAIM_MS, refundReceipt } from "@/server/orders/refunds";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import {
  FAKE_GATEWAY_COLLECTION,
  createFakePayments,
  simulateFakePayment,
} from "@/server/providers/fake-payments";
import type { GatewayRefund, PaymentGateway } from "@/server/providers/types";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder } from "../helpers/orders";

/** executeRefund's claim (Task O9). */
const AUDIT = "audit_logs";
let clock: ReturnType<typeof installClock>;
let fake: PaymentGateway;
let refundCalls: { paymentId: string; amountPaise: number; receipt: string }[];

beforeAll(async () => {
  resetDepsForTests();
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  clock = installClock("2026-11-29T05:00:00Z");
  await clearCollections(
    ORDERS_COLLECTION,
    PRESCRIPTIONS_COLLECTION,
    AUDIT,
    FAKE_GATEWAY_COLLECTION,
  );
  fake = createFakePayments();
  refundCalls = [];
  installGateway(fake);
});
afterEach(() => vi.restoreAllMocks());

/** Installs `gateway` with its `refund` calls counted in `refundCalls`. */
function installGateway(gateway: PaymentGateway, refund = gateway.refund.bind(gateway)): void {
  setDepsForTests({
    payments: {
      ...gateway,
      refund: async (i) => {
        refundCalls.push(i);
        return refund(i);
      },
    },
  });
}

/** The fake, answering every refund `pending` (as Razorpay usually does) instead of `processed`. */
const pendingFake = () =>
  installGateway(fake, async (i): Promise<GatewayRefund> => ({
    ...(await fake.refund(i)),
    status: "pending",
  }));

/** A prepaid order paid through the fake, then cancelled with its refund due (`refund_pending`). */
async function seedDueRefund(overrides: Partial<OrderDoc> = {}): Promise<OrderDoc> {
  const base = await seedOrder();
  const { gatewayOrderId } = await fake.createOrder({
    amountPaise: base.totals.payablePaise,
    receipt: base.number,
    notes: {},
  });
  const { paymentId } = await simulateFakePayment({ gatewayOrderId, outcome: "captured" });
  const order: OrderDoc = {
    ...base,
    status: "cancelled",
    cancel: { reason: "ordered_by_mistake", note: null, by: "customer" },
    payment: {
      method: "prepaid",
      status: "refund_pending",
      gatewayOrderId,
      paymentId,
      paidAt: clock.now(),
      codCollectedAt: null,
      refund: { id: null, claimUntil: null, requestedAt: null, processedAt: null },
    },
    ...overrides,
  };
  await (
    await getDb()
  )
    .collection<OrderDoc>(ORDERS_COLLECTION)
    .replaceOne({ _id: base._id }, order);
  return order;
}

const reread = async (o: OrderDoc) =>
  (await (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION).findOne({ _id: o._id }))!;
const audits = async (action: AuditEntry["action"]) =>
  (await getDb()).collection<AuditEntry>(AUDIT).find({ action }).toArray();
const fakeRefunds = async () =>
  (await getDb()).collection(FAKE_GATEWAY_COLLECTION).find({ type: "refund" }).toArray();

describe("executeRefund", () => {
  it("claims the order, requests one full refund with receipt rf_<number>, and is then not due", async () => {
    pendingFake();
    const order = await seedDueRefund();
    expect(await executeRefund(order._id, clock.now())).toBe("requested");

    expect(refundCalls).toEqual([
      {
        paymentId: order.payment.paymentId,
        amountPaise: order.totals.payablePaise,
        receipt: `rf_${order.number}`,
      },
    ]);
    const stored = await fakeRefunds();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ receipt: refundReceipt(order.number) });
    const after = await reread(order);
    expect(after.payment.status).toBe("refund_pending");
    expect(after.payment.refund).toEqual({
      id: stored[0]!._id,
      claimUntil: null,
      requestedAt: clock.now(),
      processedAt: null,
    });
    expect(after.rev).toBeGreaterThan(order.rev);
    const rows = await audits("payment.refund_requested");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor: { type: "system" },
      target: { type: "order", id: order._id.toHexString() },
      meta: { amountPaise: order.totals.payablePaise },
    });

    expect(await executeRefund(order._id, clock.now())).toBe("not_due");
    expect(refundCalls).toHaveLength(1);
  });

  it("marks the order refunded at once when the gateway answers processed", async () => {
    const order = await seedDueRefund();
    expect(await executeRefund(order._id, clock.now())).toBe("processed");
    const after = await reread(order);
    expect(after.payment.status).toBe("refunded");
    expect(after.payment.refund).toMatchObject({
      claimUntil: null,
      requestedAt: clock.now(),
      processedAt: clock.now(),
    });
    expect(await audits("payment.refund_requested")).toHaveLength(1);
    expect(await audits("payment.refunded")).toHaveLength(1);
    expect(await executeRefund(order._id, clock.now())).toBe("not_due");
  });

  it("calls the gateway once for three concurrent calls", async () => {
    pendingFake();
    const order = await seedDueRefund();
    const results = await Promise.all([0, 1, 2].map(() => executeRefund(order._id, clock.now())));
    expect(results.filter((r) => r === "requested")).toHaveLength(1);
    expect(results.every((r) => ["requested", "busy", "not_due"].includes(r))).toBe(true);
    expect(refundCalls).toHaveLength(1);
    expect(await fakeRefunds()).toHaveLength(1);
    expect(await audits("payment.refund_requested")).toHaveLength(1);
  });

  it("is busy while another call holds the claim, and takes over a claim that has expired", async () => {
    pendingFake();
    const order = await seedDueRefund();
    // Another run claimed the order and then died before recording anything.
    const claimUntil = new Date(clock.now().getTime() + REFUND_CLAIM_MS);
    await (
      await getDb()
    )
      .collection<OrderDoc>(ORDERS_COLLECTION)
      .updateOne({ _id: order._id }, { $set: { "payment.refund.claimUntil": claimUntil } });

    expect(await executeRefund(order._id, clock.now())).toBe("busy");
    clock.advance(REFUND_CLAIM_MS - 1);
    expect(await executeRefund(order._id, clock.now())).toBe("busy");
    expect(refundCalls).toHaveLength(0);

    clock.advance(1);
    expect(await executeRefund(order._id, clock.now())).toBe("requested");
    expect(refundCalls).toHaveLength(1);
  });

  it("leases from the fresh clock, so a stale caller now cannot let a second call take over", async () => {
    pendingFake();
    let answer!: () => void;
    const gate = new Promise<void>((r) => (answer = r));
    installGateway(fake, async (i) => {
      if (refundCalls.length === 1) await gate; // The first refund call is still in flight.
      return { ...(await fake.refund(i)), status: "pending" };
    });
    const order = await seedDueRefund();
    // A cron run that read its now one lease ago, at the start of the request.
    const first = executeRefund(order._id, new Date(clock.now().getTime() - REFUND_CLAIM_MS));
    await vi.waitFor(() => expect(refundCalls).toHaveLength(1));
    expect(await executeRefund(order._id, clock.now())).toBe("busy");
    answer();
    expect(await first).toBe("requested");
    expect(refundCalls).toHaveLength(1);
    expect(await fakeRefunds()).toHaveLength(1);
  });

  it("refuses an order whose refund is not due, without calling the gateway", async () => {
    const cod = await seedOrder();
    const held = await seedDueRefund({ status: "on_hold", cancel: null });
    const refunded = await seedDueRefund();
    await (
      await getDb()
    )
      .collection<OrderDoc>(ORDERS_COLLECTION)
      .updateOne({ _id: refunded._id }, { $set: { "payment.status": "refunded" } });
    const noPayment = await seedDueRefund();
    await (
      await getDb()
    )
      .collection<OrderDoc>(ORDERS_COLLECTION)
      .updateOne({ _id: noPayment._id }, { $set: { "payment.paymentId": null } });

    for (const o of [cod, held, refunded, noPayment]) {
      expect(await executeRefund(o._id, clock.now())).toBe("not_due");
    }
    expect(await executeRefund(new ObjectId(), clock.now())).toBe("not_due");
    expect(refundCalls).toHaveLength(0);
    // The held order (F16 deferral) keeps its unclaimed refund for the cancel.
    expect((await reread(held)).payment.refund?.claimUntil).toBeNull();
  });
});
