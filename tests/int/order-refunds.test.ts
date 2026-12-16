import { ObjectId } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditEntry } from "@/server/audit";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import { ORDERS_COLLECTION, type OrderDoc } from "@/server/orders/orders";
import {
  executeRefund,
  markRefundProcessed,
  REFUND_CLAIM_MS,
  refundReceipt,
  releaseFailedRefund,
} from "@/server/orders/refunds";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import {
  FAKE_GATEWAY_COLLECTION,
  createFakePayments,
  simulateFakePayment,
} from "@/server/providers/fake-payments";
import { GatewayError, type GatewayRefund, type PaymentGateway } from "@/server/providers/types";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder } from "../helpers/orders";

/** executeRefund's claim, and the paths that mark a refund processed or failed (Task O9). */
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
    const rows = await audits("refund.requested");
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
    expect(await audits("refund.requested")).toHaveLength(1);
    expect(await audits("refund.processed")).toHaveLength(1);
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
    expect(await audits("refund.requested")).toHaveLength(1);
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

describe("a delivered order with an approved return (D9)", () => {
  const returned = (status: "open" | "approved" | "rejected" = "approved") => ({
    status: "delivered" as const,
    cancel: null,
    return: {
      reason: "damaged" as const,
      reportedAt: new Date("2026-11-29T05:00:00Z"),
      openedAt: new Date("2026-11-29T05:00:00Z"),
      openedBy: new ObjectId(),
      status,
      decidedAt: null,
      decidedBy: null,
      settlement: "gateway" as const,
      note: null,
    },
  });

  it("is due: executeRefund refunds it once and the status stays delivered", async () => {
    pendingFake();
    const order = await seedDueRefund(returned());
    expect(await executeRefund(order._id, clock.now())).toBe("requested");
    expect(refundCalls).toHaveLength(1);
    expect(refundCalls[0]!.receipt).toBe(`rf_${order.number}`);
    const after = await reread(order);
    expect(after.status).toBe("delivered");
    expect(after.payment.refund?.id).toEqual(expect.any(String));
    expect(await executeRefund(order._id, clock.now())).toBe("not_due");
  });

  it("is not due while the return is open or rejected, or the order has no return", async () => {
    for (const o of [
      await seedDueRefund(returned("open")),
      await seedDueRefund(returned("rejected")),
      await seedDueRefund({ status: "delivered", cancel: null }),
    ]) {
      expect(await executeRefund(o._id, clock.now())).toBe("not_due");
    }
    expect(refundCalls).toHaveLength(0);
  });

  it("is listed as due and requested by the cron's reads, and not while its lease is held", async () => {
    const { listDueRefunds, listRequestedRefunds } = await import("@/server/orders/orders");
    const free = await seedDueRefund(returned());
    const leased = await seedDueRefund(returned());
    const cancelled = await seedDueRefund();
    const col = (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION);
    const future = new Date(clock.now().getTime() + 60_000);
    await col.updateMany(
      { _id: { $in: [leased._id, cancelled._id] } },
      { $set: { "payment.refund.claimUntil": future } },
    );
    const due = (await listDueRefunds({ now: clock.now(), limit: 50 })).map((o) => o._id);
    expect(due).toEqual([free._id]);

    // Requested: a returned order is polled like a cancelled one.
    await col.updateMany(
      { _id: { $in: [free._id, leased._id, cancelled._id] } },
      { $set: { "payment.refund.id": "rfnd_1", "payment.refund.requestedAt": clock.now() } },
    );
    const requested = await listRequestedRefunds({ requestedBefore: clock.now(), limit: 50 });
    expect(requested.map((o) => o._id.toHexString()).sort()).toEqual(
      [free._id, leased._id, cancelled._id].map((i) => i.toHexString()).sort(),
    );
  });
});

describe("executeRefund when the refund cannot be requested", () => {
  /** Asserts the refund is blocked for staff with `blocked`, one `refund.blocked` row, never retried. */
  async function expectBlocked(order: OrderDoc, blocked: string, code: string) {
    const after = await reread(order);
    expect(after.payment.status).toBe("refund_pending");
    expect(after.payment.refund).toMatchObject({ id: null, claimUntil: null, blocked });
    expect(await audits("refund.requested")).toHaveLength(0);
    const rows = await audits("refund.blocked");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor: { type: "system" },
      target: { type: "order", id: order._id.toHexString() },
      meta: { amountPaise: order.totals.payablePaise, reason: blocked, code },
    });
    // refund.failed is for failures that will be retried.
    expect(await audits("refund.failed")).toHaveLength(0);
    const calls = refundCalls.length;
    clock.advance(REFUND_CLAIM_MS);
    installGateway(fake);
    expect(await executeRefund(order._id, clock.now())).toBe("not_due");
    expect(refundCalls).toHaveLength(calls);
  }

  it.each([
    ["rejected", "rejected"],
    ["not_found", "rejected"],
    ["payments_disabled", "payments_disabled"],
  ] as const)(
    "blocks the refund for staff when the refund call is refused (%s)",
    async (code, blocked) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      installGateway(fake, async () => {
        throw new GatewayError(code);
      });
      const order = await seedDueRefund();
      expect(await executeRefund(order._id, clock.now())).toBe("blocked");
      await expectBlocked(order, blocked, code);
    },
  );

  /** The fake, whose payment lookup throws `code`; refund calls are still counted. */
  function lookupFails(code: GatewayError["code"]) {
    setDepsForTests({
      payments: {
        ...fake,
        fetchPayment: async () => {
          throw new GatewayError(code);
        },
        refund: async (i) => {
          refundCalls.push(i);
          return fake.refund(i);
        },
      },
    });
  }

  it.each([
    ["not_found", "rejected"],
    ["rejected", "rejected"],
    ["payments_disabled", "payments_disabled"],
  ] as const)(
    "blocks the refund when the payment lookup is refused (%s)",
    async (code, blocked) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      lookupFails(code);
      const order = await seedDueRefund();
      expect(await executeRefund(order._id, clock.now())).toBe("blocked");
      expect(refundCalls).toHaveLength(0);
      await expectBlocked(order, blocked, code);
    },
  );

  it.each(["lookup", "refund"] as const)(
    "keeps the lease and blocks nothing when the gateway rejects our keys (auth, at the %s)",
    async (site) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const auth = async (): Promise<never> => {
        throw new GatewayError("auth");
      };
      setDepsForTests({
        payments: {
          ...fake,
          ...(site === "lookup" ? { fetchPayment: auth } : {}),
          refund: async (i) => {
            refundCalls.push(i);
            return site === "refund" ? auth() : fake.refund(i);
          },
        },
      });
      const order = await seedDueRefund();
      expect(await executeRefund(order._id, clock.now())).toBe("failed");
      const after = await reread(order);
      expect(after.payment.refund).toMatchObject({
        id: null,
        claimUntil: new Date(clock.now().getTime() + REFUND_CLAIM_MS),
      });
      expect(after.payment.refund?.blocked ?? null).toBeNull();
      expect(await (await getDb()).collection(AUDIT).countDocuments()).toBe(0);
      // The error name and its code only: a key fault says nothing about the payment.
      expect(log.mock.calls.map((c) => JSON.parse(c[0] as string))).toEqual([
        {
          level: "error",
          event: "refund failed",
          orderId: order._id.toHexString(),
          err: "GatewayError",
          code: "auth",
        },
      ]);
      expect(await executeRefund(order._id, clock.now())).toBe("busy");

      // Once the keys are fixed and the lease has expired, the refund goes through.
      clock.advance(REFUND_CLAIM_MS);
      pendingFake();
      expect(await executeRefund(order._id, clock.now())).toBe("requested");
    },
  );

  it("gives the lease back when the payment lookup is unavailable, and a retry requests it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    lookupFails("unavailable");
    const order = await seedDueRefund();
    expect(await executeRefund(order._id, clock.now())).toBe("failed");
    expect(refundCalls).toHaveLength(0);
    const after = await reread(order);
    expect(after.payment.refund).toMatchObject({ id: null, claimUntil: null });
    expect(after.payment.refund?.blocked ?? null).toBeNull();
    expect((await audits("refund.failed"))[0]?.meta).toMatchObject({ reason: "unavailable" });

    pendingFake();
    expect(await executeRefund(order._id, clock.now())).toBe("requested");
  });

  it("rolls the change back when its audit row cannot be written", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const db = await getDb();
    const rejectAudits = (on: boolean) =>
      db.command({ collMod: AUDIT, validator: on ? { $expr: false } : {} });
    const order = await seedDueRefund();
    const before = await reread(order);
    for (const answer of ["pending", "rejected"] as const) {
      installGateway(fake, async (i): Promise<GatewayRefund> => {
        if (answer === "rejected") throw new GatewayError("rejected");
        return { ...(await fake.refund(i)), status: "pending" };
      });
      await rejectAudits(true);
      try {
        await expect(executeRefund(order._id, clock.now())).rejects.toThrow();
      } finally {
        await rejectAudits(false);
      }
      // Neither the refund id nor the block landed; only the lease (no money state) remains.
      const after = await reread(order);
      expect(after.payment.status).toBe("refund_pending");
      expect(after.payment.refund).toMatchObject({ id: null, requestedAt: null });
      expect(after.payment.refund?.blocked ?? null).toBeNull();
      expect(await db.collection(AUDIT).countDocuments()).toBe(0);
      clock.advance(REFUND_CLAIM_MS);
    }
    expect(before.payment.refund?.id).toBeNull();
    // Once audits work again, the expired lease is taken over and the refund adopted by receipt.
    installGateway(fake);
    expect(await executeRefund(order._id, clock.now())).toBe("processed");
    expect(await fakeRefunds()).toHaveLength(1);
  });

  it("keeps the lease when the refund call is unavailable, logs ids only, and never refunds twice", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    // The refund lands at the gateway, but the answer is lost (a timeout or a 5xx).
    installGateway(fake, async (i) => {
      await fake.refund(i);
      throw new GatewayError("unavailable");
    });
    const order = await seedDueRefund();
    expect(await executeRefund(order._id, clock.now())).toBe("refund_unconfirmed");
    // Nothing changed hands yet, so nothing is audited until the refund is confirmed.
    expect(await audits("refund.failed")).toHaveLength(0);

    const after = await reread(order);
    expect(after.payment.refund).toMatchObject({
      id: null,
      claimUntil: new Date(clock.now().getTime() + REFUND_CLAIM_MS),
    });
    expect(log).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).toContain(order._id.toHexString());
    expect(logged).toContain("unavailable");
    for (const secret of [order.address.name, order.address.mobile, order.payment.paymentId!]) {
      expect(logged).not.toContain(secret);
    }

    installGateway(fake);
    expect(await executeRefund(order._id, clock.now())).toBe("busy");
    clock.advance(REFUND_CLAIM_MS);
    // After the lease, the retry finds the refund by its receipt instead of making a second one.
    expect(await executeRefund(order._id, clock.now())).toBe("processed");
    expect(await fakeRefunds()).toHaveLength(1);
    expect((await reread(order)).payment.status).toBe("refunded");
  });

  it("gives the lease back when the gateway answers failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    installGateway(fake, async (i): Promise<GatewayRefund> => ({
      ...(await fake.refund(i)),
      status: "failed",
    }));
    const order = await seedDueRefund();
    expect(await executeRefund(order._id, clock.now())).toBe("failed");
    expect((await reread(order)).payment.refund).toMatchObject({ id: null, claimUntil: null });
    expect((await audits("refund.failed"))[0]?.meta).toMatchObject({ reason: "refund_failed" });
  });

  it("blocks the refund for staff when the captured amount differs from the order's total", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const order = await seedDueRefund();
    await (
      await getDb()
    )
      .collection<OrderDoc>(ORDERS_COLLECTION)
      .updateOne({ _id: order._id }, { $inc: { "totals.payablePaise": 100 } });
    expect(await executeRefund(order._id, clock.now())).toBe("blocked");
    expect(refundCalls).toHaveLength(0);
    const after = await reread(order);
    expect(after.payment.status).toBe("refund_pending");
    expect(after.payment.refund).toMatchObject({
      id: null,
      claimUntil: null,
      blocked: "amount_mismatch",
    });
    expect(after.rev).toBeGreaterThan(order.rev);
    const rows = await audits("refund.mismatch");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor: { type: "system" },
      target: { type: "order", id: order._id.toHexString() },
      meta: {
        amountPaise: order.totals.payablePaise + 100,
        capturedPaise: order.totals.payablePaise,
      },
    });
    expect(await audits("refund.failed")).toHaveLength(0);
    expect((await audits("refund.blocked"))[0]?.meta).toMatchObject({ reason: "amount_mismatch" });

    // Blocked: no later run retries it, even after the lease would have expired.
    clock.advance(REFUND_CLAIM_MS);
    expect(await executeRefund(order._id, clock.now())).toBe("not_due");
    expect(refundCalls).toHaveLength(0);
    expect(await audits("refund.mismatch")).toHaveLength(1);
  });

  it("records nothing when its lease was taken over while the gateway answered", async () => {
    const order = await seedDueRefund();
    installGateway(fake, async (i) => {
      // The lease expired mid-call and another run took it.
      await (
        await getDb()
      )
        .collection<OrderDoc>(ORDERS_COLLECTION)
        .updateOne(
          { _id: order._id },
          { $set: { "payment.refund.claimUntil": new Date(clock.now().getTime() + 1) } },
        );
      return fake.refund(i);
    });
    expect(await executeRefund(order._id, clock.now())).toBe("busy");
    const after = await reread(order);
    expect(after.payment.status).toBe("refund_pending");
    expect(after.payment.refund?.id).toBeNull();
    expect(await audits("refund.requested")).toHaveLength(0);
  });
});

describe("markRefundProcessed and releaseFailedRefund", () => {
  /** Answers each refund `pending` with a new id, as Razorpay does for a retry (`_2`, `_3`). */
  function sequentialRefunds(): void {
    let n = 0;
    installGateway(fake, async (): Promise<GatewayRefund> => {
      n += 1;
      return { refundId: `rfnd_test_${n}`, status: "pending" };
    });
  }

  it("refuses refund event ids that do not match the gateway's id patterns", async () => {
    const now = clock.now();
    for (const [paymentId, refundId] of [
      ["pay_ok", "x"],
      ["x", "rfnd_ok"],
      ["pay_ok", "rfnd_$ne"],
      ["pay_" + "a".repeat(61), "rfnd_ok"],
    ]) {
      await expect(
        markRefundProcessed({ paymentId: paymentId!, refundId: refundId!, now }),
      ).rejects.toThrow();
      await expect(
        releaseFailedRefund({ paymentId: paymentId!, refundId: refundId!, now }),
      ).rejects.toThrow();
    }
  });

  it("marks a requested refund processed once", async () => {
    sequentialRefunds();
    const order = await seedDueRefund();
    expect(await executeRefund(order._id, clock.now())).toBe("requested");
    const paymentId = order.payment.paymentId!;
    clock.advance(60_000);

    expect(await markRefundProcessed({ paymentId, refundId: "rfnd_other", now: clock.now() })).toBe(
      false,
    );
    expect(
      await markRefundProcessed({
        paymentId: "pay_other",
        refundId: "rfnd_test_1",
        now: clock.now(),
      }),
    ).toBe(false);
    expect(
      await markRefundProcessed({ paymentId, refundId: "rfnd_test_1", now: clock.now() }),
    ).toBe(true);
    const after = await reread(order);
    expect(after.payment.status).toBe("refunded");
    expect(after.payment.refund).toMatchObject({ id: "rfnd_test_1", processedAt: clock.now() });
    const rows = await audits("refund.processed");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor: { type: "system" },
      target: { type: "order", id: order._id.toHexString() },
      meta: { amountPaise: order.totals.payablePaise },
    });

    expect(
      await markRefundProcessed({ paymentId, refundId: "rfnd_test_1", now: clock.now() }),
    ).toBe(false);
    expect(await audits("refund.processed")).toHaveLength(1);
    expect(
      await releaseFailedRefund({ paymentId, refundId: "rfnd_test_1", now: clock.now() }),
    ).toBe(false);
  });

  it("releases a failed refund so the next executeRefund requests a new one", async () => {
    sequentialRefunds();
    const order = await seedDueRefund();
    const paymentId = order.payment.paymentId!;
    expect(await executeRefund(order._id, clock.now())).toBe("requested");

    expect(await releaseFailedRefund({ paymentId, refundId: "rfnd_other", now: clock.now() })).toBe(
      false,
    );
    expect(
      await releaseFailedRefund({ paymentId, refundId: "rfnd_test_1", now: clock.now() }),
    ).toBe(true);
    const failedRows = await audits("refund.failed");
    expect(failedRows).toHaveLength(1);
    expect(failedRows[0]).toMatchObject({
      actor: { type: "system" },
      target: { type: "order", id: order._id.toHexString() },
      meta: { amountPaise: order.totals.payablePaise, reason: "refund_failed" },
    });
    const released = await reread(order);
    expect(released.payment.status).toBe("refund_pending");
    expect(released.payment.refund).toEqual({
      id: null,
      claimUntil: null,
      requestedAt: null,
      processedAt: null,
    });
    expect(
      await releaseFailedRefund({ paymentId, refundId: "rfnd_test_1", now: clock.now() }),
    ).toBe(false);
    // A late "processed" for the failed refund changes nothing.
    expect(
      await markRefundProcessed({ paymentId, refundId: "rfnd_test_1", now: clock.now() }),
    ).toBe(false);

    expect(await executeRefund(order._id, clock.now())).toBe("requested");
    expect(refundCalls).toHaveLength(2);
    expect(refundCalls[1]).toEqual(refundCalls[0]);
    expect((await reread(order)).payment.refund?.id).toBe("rfnd_test_2");
    expect(
      await markRefundProcessed({ paymentId, refundId: "rfnd_test_2", now: clock.now() }),
    ).toBe(true);
    expect((await reread(order)).payment.status).toBe("refunded");
    expect(await audits("refund.requested")).toHaveLength(2);
  });
});
