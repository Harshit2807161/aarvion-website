import { Collection } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as ACT } from "@/app/api/admin/orders/[number]/actions/route";
import {
  actOnOrder,
  dashboardCounts,
  offeredActions,
  StaffOrderAction,
} from "@/server/admin/orders";
import { requireStaff, type StaffContext } from "@/server/admin/guard";
import type { AuditEntry } from "@/server/audit";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import { NOTIFICATIONS_COLLECTION, type NotificationDoc } from "@/server/notifications/outbox";
import { ORDERS_COLLECTION, countStaffQueue, type OrderDoc } from "@/server/orders/orders";
import { executeRefund } from "@/server/orders/refunds";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import { hasUnfinishedOrder } from "@/server/privacy/kept";
import {
  FAKE_GATEWAY_COLLECTION,
  createFakePayments,
  simulateFakePayment,
} from "@/server/providers/fake-payments";
import type { PaymentGateway } from "@/server/providers/types";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { jsonPost } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder } from "../helpers/orders";
import { seedStaff } from "../helpers/staff";

/**
 * Cancels after packing (D24 I2, controller ruling): a packed order found out of stock is cancelled
 * `out_of_stock`, and a shipped order the courier brought back is "Returned to sender" (`rto`).
 * Both go through `applyTransition` (status, audit row and customer message in one transaction),
 * and money leaves only through `executeRefund`.
 */
const AUDIT = "audit_logs";
let clock: ReturnType<typeof installClock>;
let fake: PaymentGateway;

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
  clock = installClock("2026-12-17T05:00:00Z");
  await clearCollections(
    ORDERS_COLLECTION,
    PRESCRIPTIONS_COLLECTION,
    AUDIT,
    NOTIFICATIONS_COLLECTION,
    FAKE_GATEWAY_COLLECTION,
    USERS_COLLECTION,
    SESSIONS_COLLECTION,
    RATE_LIMITS_COLLECTION,
  );
  fake = createFakePayments();
  setDepsForTests({ payments: fake });
});
afterEach(() => vi.restoreAllMocks());

async function staffCtx(): Promise<StaffContext> {
  const { cookie } = await seedStaff("operations");
  return requireStaff(
    new Request("http://localhost/api/admin/orders/x/actions", { headers: { cookie } }),
    "orders.act",
  );
}

const db = async () => getDb();
const reread = async (o: OrderDoc) =>
  (await (await db()).collection<OrderDoc>(ORDERS_COLLECTION).findOne({ _id: o._id }))!;
const audits = async (action: AuditEntry["action"]) =>
  (await db()).collection<AuditEntry>(AUDIT).find({ action }).toArray();
const outbox = async (o: OrderDoc) =>
  (
    await (
      await db()
    )
      .collection<NotificationDoc>(NOTIFICATIONS_COLLECTION)
      .find({ orderId: o._id })
      .toArray()
  )
    .map((n) => `${n.type}:${n.channel}`)
    .sort();
const fakeRefunds = async () =>
  (await db()).collection(FAKE_GATEWAY_COLLECTION).find({ type: "refund" }).toArray();
const body = (b: unknown) => StaffOrderAction.parse(b);

const SHIPMENT = { courier: "Blue Dart", awb: "77432209187", trackingUrl: null };

/** A COD order in `status`; a shipped one carries its shipment. */
const seedCod = (status: OrderDoc["status"]) =>
  seedOrder({ status, ...(status === "shipped" ? { shipment: SHIPMENT } : {}) });

/** A prepaid order paid through the fake gateway, in `status`. */
async function seedPaid(status: OrderDoc["status"]): Promise<OrderDoc> {
  const base = await seedCod(status);
  const { gatewayOrderId } = await fake.createOrder({
    amountPaise: base.totals.payablePaise,
    receipt: base.number,
    notes: {},
  });
  const { paymentId } = await simulateFakePayment({ gatewayOrderId, outcome: "captured" });
  const order: OrderDoc = {
    ...base,
    payment: {
      method: "prepaid",
      status: "paid",
      gatewayOrderId,
      paymentId,
      paidAt: clock.now(),
      codCollectedAt: null,
      refund: null,
    },
  };
  await (await db()).collection<OrderDoc>(ORDERS_COLLECTION).replaceOne({ _id: base._id }, order);
  return order;
}

const outOfStock = (o: OrderDoc) => ({
  action: "cancel",
  reason: "out_of_stock",
  expectedRev: o.rev,
});
const rto = (o: OrderDoc) => ({ action: "return_to_sender", expectedRev: o.rev });

async function act(o: OrderDoc, b: unknown, staff?: StaffContext) {
  return actOnOrder({
    number: o.number,
    body: body(b),
    staff: staff ?? (await staffCtx()),
    now: clock.now(),
  });
}

describe("what staff are offered", () => {
  it("offers cancel on a packed order and Returned to sender on a shipped one", async () => {
    expect(offeredActions(await seedCod("packed"))).toEqual(["ship", "hold", "cancel"]);
    expect(offeredActions(await seedCod("shipped"))).toEqual(["deliver", "return_to_sender"]);
    expect(offeredActions(await seedPaid("shipped"))).toEqual(["deliver", "return_to_sender"]);
    expect(offeredActions(await seedCod("delivered"))).toEqual(["cod_collected"]);
  });

  it("takes return_to_sender strictly, with expectedRev and nothing else", () => {
    expect(StaffOrderAction.safeParse({ action: "return_to_sender", expectedRev: 0 }).success).toBe(
      true,
    );
    expect(StaffOrderAction.safeParse({ action: "return_to_sender" }).success).toBe(false);
    expect(
      StaffOrderAction.safeParse({ action: "return_to_sender", expectedRev: 0, reason: "rto" })
        .success,
    ).toBe(false);
    // `rto` is never a reason of the plain cancel form.
    expect(
      StaffOrderAction.safeParse({ action: "cancel", reason: "rto", expectedRev: 0 }).success,
    ).toBe(false);
  });
});

describe("a packed order found out of stock", () => {
  it("cancels a paid order out_of_stock and refunds it once, with its audit row and messages", async () => {
    const staff = await staffCtx();
    const o = await seedPaid("packed");
    const res = await act(o, outOfStock(o), staff);
    expect(res).toMatchObject({ ok: true });
    if (!res.ok) throw new Error(res.error);
    expect(["requested", "processed"]).toContain(res.refund);

    const stored = await reread(o);
    expect(stored.status).toBe("cancelled");
    expect(stored.cancel).toEqual({ reason: "out_of_stock", note: null, by: "staff" });
    expect(stored.statusHistory.at(-1)).toMatchObject({
      from: "packed",
      to: "cancelled",
      by: "staff",
      reason: "out_of_stock",
    });
    expect(stored.payment.status).toBe("refunded");
    const refunds = await fakeRefunds();
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({ receipt: `rf_${o.number}` });
    const rows = await audits("order.status");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor: staff.actor,
      target: { type: "order", id: o._id.toHexString() },
      meta: { from: "packed", to: "cancelled", by: "staff" },
    });
    expect(await outbox(stored)).toEqual([
      "out_of_stock:email",
      "out_of_stock:sms",
      "refunded:email",
      "refunded:sms",
    ]);
    // The existing refund path is idempotent: asking again moves no money.
    expect(await executeRefund(o._id, clock.now())).toBe("not_due");
    expect(await fakeRefunds()).toHaveLength(1);
  });

  it("cancels a COD order with no refund and its own message", async () => {
    const o = await seedCod("packed");
    const res = await act(o, outOfStock(o));
    expect(res).toMatchObject({ ok: true, refund: null });
    const stored = await reread(o);
    expect(stored.status).toBe("cancelled");
    expect(stored.payment).toMatchObject({ status: "pending", refund: null, codCollectedAt: null });
    expect(await fakeRefunds()).toEqual([]);
    expect(await outbox(stored)).toEqual(["out_of_stock:email", "out_of_stock:sms"]);
  });

  it("refuses any other reason with invalid_transition, writing nothing", async () => {
    const o = await seedPaid("packed");
    for (const reason of ["customer_request", "undeliverable", "other"]) {
      const res = await act(o, { action: "cancel", reason, expectedRev: o.rev });
      expect(res).toMatchObject({ ok: false, error: "invalid_transition" });
    }
    expect(await reread(o)).toEqual(o);
    expect(await audits("order.status")).toEqual([]);
    expect(await fakeRefunds()).toEqual([]);
  });
});

describe("a shipped order returned to sender (RTO)", () => {
  it("cancels a prepaid order rto and refunds it once, with its audit row and messages", async () => {
    const staff = await staffCtx();
    const o = await seedPaid("shipped");
    const res = await act(o, rto(o), staff);
    expect(res).toMatchObject({ ok: true });
    if (!res.ok) throw new Error(res.error);
    expect(["requested", "processed"]).toContain(res.refund);

    const stored = await reread(o);
    expect(stored.status).toBe("cancelled");
    expect(stored.cancel).toEqual({ reason: "rto", note: null, by: "staff" });
    expect(stored.statusHistory.at(-1)).toMatchObject({ from: "shipped", reason: "rto" });
    // The shipment stays on record.
    expect(stored.shipment).toEqual(SHIPMENT);
    expect(stored.payment.status).toBe("refunded");
    expect(await fakeRefunds()).toHaveLength(1);
    const rows = await audits("order.status");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor: staff.actor,
      meta: { from: "shipped", to: "cancelled", by: "staff" },
    });
    expect(await outbox(stored)).toEqual([
      "refunded:email",
      "refunded:sms",
      "returned_to_sender:email",
      "returned_to_sender:sms",
    ]);
    expect(await executeRefund(o._id, clock.now())).toBe("not_due");
    expect(await fakeRefunds()).toHaveLength(1);
  });

  it("cancels a COD order with nothing to collect: no refund, and no COD queue expects cash", async () => {
    const o = await seedCod("shipped");
    const before = await dashboardCounts(clock.now());
    const res = await act(o, rto(o));
    expect(res).toMatchObject({ ok: true, refund: null });
    const stored = await reread(o);
    expect(stored.status).toBe("cancelled");
    expect(stored.payment).toMatchObject({ status: "pending", refund: null, codCollectedAt: null });
    expect(await fakeRefunds()).toEqual([]);
    expect(await outbox(stored)).toEqual(["returned_to_sender:email", "returned_to_sender:sms"]);
    // No cash is due for it anywhere: the queues, the dashboard, the actions, the erase guard.
    expect(await countStaffQueue("cod_to_collect", clock.now())).toBe(0);
    expect(await countStaffQueue("returns_cash_due", clock.now())).toBe(0);
    expect(await countStaffQueue("refund_pending", clock.now())).toBe(0);
    const after = await dashboardCounts(clock.now());
    expect(after.queues).toEqual(before.queues);
    expect(offeredActions(stored)).toEqual([]);
    expect(await hasUnfinishedOrder(o.userId)).toBe(false);
  });

  it("refuses a plain cancel of a shipped order; only return_to_sender reaches it", async () => {
    const o = await seedPaid("shipped");
    const res = await act(o, { action: "cancel", reason: "undeliverable", expectedRev: o.rev });
    expect(res).toMatchObject({ ok: false, error: "invalid_transition" });
    expect(await reread(o)).toEqual(o);
  });

  it("refuses return_to_sender on any status but shipped, writing nothing", async () => {
    for (const status of ["placed", "confirmed", "packed", "delivered", "on_hold"] as const) {
      const o = await seedPaid(status);
      const res = await act(o, rto(o));
      expect(res).toMatchObject({ ok: false, error: "invalid_transition" });
      expect(await reread(o)).toEqual(o);
    }
    expect(await audits("order.status")).toEqual([]);
    expect(await fakeRefunds()).toEqual([]);
  });

  it("writes nothing when the message cannot be enqueued: the change and its message are one transaction", async () => {
    const o = await seedPaid("shipped");
    const real = Collection.prototype.updateOne;
    vi.spyOn(Collection.prototype, "updateOne").mockImplementation(function (
      this: Collection,
      ...args: Parameters<Collection["updateOne"]>
    ) {
      if (this.collectionName === NOTIFICATIONS_COLLECTION) throw new Error("outbox down");
      return real.apply(this, args);
    } as Collection["updateOne"]);
    await expect(act(o, rto(o))).rejects.toThrow("outbox down");
    vi.restoreAllMocks();
    expect(await reread(o)).toEqual(o);
    expect(await audits("order.status")).toEqual([]);
    expect(await outbox(o)).toEqual([]);
    expect(await fakeRefunds()).toEqual([]);
  });
});

describe("POST /api/admin/orders/[number]/actions: a second late cancel", () => {
  const post = (cookie: string, o: OrderDoc, b: unknown) =>
    ACT(jsonPost(`/api/admin/orders/${o.number}/actions`, b, { cookie }), {
      params: Promise.resolve({ number: o.number }),
    });

  it("answers 200 once, then 409 for a replay (stale) and a fresh retry (invalid_transition), with one refund", async () => {
    const { cookie } = await seedStaff("operations");
    for (const [o, b] of [
      [await seedPaid("shipped"), rto],
      [await seedPaid("packed"), outOfStock],
    ] as const) {
      const first = await post(cookie, o, b(o));
      expect(first.status).toBe(200);
      const done = await first.json();
      expect(done.order).toMatchObject({ status: "cancelled", rev: o.rev + 1, actions: [] });

      const replay = await post(cookie, o, b(o));
      expect(replay.status).toBe(409);
      expect((await replay.json()).error).toBe("stale");

      // The refund's own writes bump the rev again: retry with the order as it is now.
      const fresh = await post(cookie, o, b(await reread(o)));
      expect(fresh.status).toBe(409);
      expect((await fresh.json()).error).toBe("invalid_transition");
    }
    expect(await fakeRefunds()).toHaveLength(2);
    expect(await audits("order.status")).toHaveLength(2);
  });
});
