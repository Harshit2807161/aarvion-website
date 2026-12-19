import { ObjectId } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { actOnOrder, offeredActions, StaffOrderAction } from "@/server/admin/orders";
import { requireStaff, type StaffContext } from "@/server/admin/guard";
import type { AuditEntry } from "@/server/audit";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import { NOTIFICATIONS_COLLECTION, type NotificationDoc } from "@/server/notifications/outbox";
import { ORDERS_COLLECTION, type OrderDoc } from "@/server/orders/orders";
import { ON_HOLD_TTL_MS } from "@/server/orders/rules";
import { holdAutoCancelAt } from "@/server/orders/view";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import {
  FAKE_GATEWAY_COLLECTION,
  createFakePayments,
  simulateFakePayment,
} from "@/server/providers/fake-payments";
import type { PaymentGateway } from "@/server/providers/types";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder, seedRx } from "../helpers/orders";
import { seedStaff } from "../helpers/staff";

/** Staff order actions (Task D6): every status change goes through applyTransition. */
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
  clock = installClock("2026-11-29T05:00:00Z");
  await clearCollections(
    ORDERS_COLLECTION,
    PRESCRIPTIONS_COLLECTION,
    AUDIT,
    NOTIFICATIONS_COLLECTION,
    FAKE_GATEWAY_COLLECTION,
  );
  fake = createFakePayments();
  setDepsForTests({ payments: fake });
});
afterEach(() => vi.restoreAllMocks());

async function staffCtx(): Promise<StaffContext> {
  const { cookie } = await seedStaff("operations");
  return requireStaff(
    new Request("http://localhost/api/admin/orders/x/act", { headers: { cookie } }),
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

/** Parses a body as the route does: zod first, before any read. */
const body = (b: unknown) => StaffOrderAction.parse(b);

/** A prepaid order paid through the fake gateway, in `status` with the payment captured. */
async function seedPaid(status: OrderDoc["status"] = "confirmed"): Promise<OrderDoc> {
  const base = await seedOrder();
  const { gatewayOrderId } = await fake.createOrder({
    amountPaise: base.totals.payablePaise,
    receipt: base.number,
    notes: {},
  });
  const { paymentId } = await simulateFakePayment({ gatewayOrderId, outcome: "captured" });
  const order: OrderDoc = {
    ...base,
    status,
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

const SHIP = {
  action: "ship",
  courier: "Blue Dart",
  awb: "7743 2209 187",
  trackingUrl: "https://www.bluedart.com/t?awb=77432209187",
} as const;

describe("StaffOrderAction", () => {
  it("takes the seven actions, strictly, each with expectedRev", () => {
    for (const b of [
      { action: "confirm" },
      { action: "hold", reason: "rx_query" },
      { action: "pack" },
      SHIP,
      { action: "deliver", cashCollected: false },
      { action: "cancel", reason: "customer_request", note: "Asked by phone" },
      { action: "cod_collected" },
    ]) {
      expect(StaffOrderAction.safeParse({ ...b, expectedRev: 0 }).success).toBe(true);
      expect(StaffOrderAction.safeParse(b).success).toBe(false);
      expect(StaffOrderAction.safeParse({ ...b, expectedRev: 0, extra: 1 }).success).toBe(false);
    }
    expect(StaffOrderAction.safeParse({ action: "pack", expectedRev: -1 }).success).toBe(false);
    expect(StaffOrderAction.safeParse({ action: "pack", expectedRev: 1.5 }).success).toBe(false);
    expect(StaffOrderAction.safeParse({ action: "refund", expectedRev: 0 }).success).toBe(false);
    expect(
      StaffOrderAction.safeParse({ action: "cancel", reason: "ordered_by_mistake", expectedRev: 0 })
        .success,
    ).toBe(false);
  });

  it("refuses a hold reason staff may not give, a bad courier and a non-https link", () => {
    const hold = { action: "hold", expectedRev: 0 };
    expect(StaffOrderAction.safeParse({ ...hold, reason: "address_query" }).success).toBe(false);
    const ship = { ...SHIP, expectedRev: 0 };
    expect(StaffOrderAction.safeParse({ ...ship, courier: "O'Neil" }).success).toBe(false);
    expect(
      StaffOrderAction.safeParse({ ...ship, trackingUrl: "http://www.bluedart.com/t" }).success,
    ).toBe(false);
  });

  it("normalises the AWB and trims the courier", () => {
    const parsed = body({ ...SHIP, courier: "  Blue Dart ", expectedRev: 0 });
    expect(parsed).toMatchObject({ courier: "Blue Dart", awb: "77432209187" });
  });
});

describe("the COD happy path", () => {
  it("confirms, packs, ships and delivers, with an operations audit row and message each", async () => {
    const staff = await staffCtx();
    let o = await seedOrder();
    const steps = [
      { action: "confirm" },
      { action: "pack" },
      SHIP,
      { action: "deliver", cashCollected: true },
    ] as const;
    for (const step of steps) {
      const res = await actOnOrder({
        number: o.number,
        body: body({ ...step, expectedRev: o.rev }),
        staff,
        now: clock.now(),
      });
      expect(res).toMatchObject({ ok: true, refund: null });
      if (!res.ok) throw new Error(res.error);
      expect(res.order.rev).toBe(o.rev + 1);
      o = res.order;
    }
    const stored = await reread(o);
    expect(stored.status).toBe("delivered");
    expect(stored.shipment).toEqual({
      courier: "Blue Dart",
      awb: "77432209187",
      trackingUrl: "https://www.bluedart.com/t?awb=77432209187",
    });
    expect(stored.payment.codCollectedAt).toEqual(clock.now());
    // M2: cash taken at delivery leaves the same trail as the explicit action.
    const cash = await audits("order.cod_collected");
    expect(cash).toHaveLength(1);
    expect(cash[0]).toMatchObject({
      actor: staff.actor,
      target: { type: "order", id: stored._id.toHexString() },
    });
    expect(stored.statusHistory.map((h) => `${h.to}:${h.by}`)).toEqual([
      "confirmed:staff",
      "packed:staff",
      "shipped:staff",
      "delivered:staff",
    ]);

    const rows = await audits("order.status");
    expect(rows).toHaveLength(4);
    for (const r of rows) expect(r.actor).toEqual(staff.actor);

    // R19: one message per channel for each change that makes one (confirm, ship, deliver).
    expect(await outbox(stored)).toEqual([
      "delivered:email",
      "delivered:sms",
      "rx_approved:email",
      "rx_approved:sms",
      "shipped:email",
      "shipped:sms",
    ]);
    const shipped = await (
      await db()
    )
      .collection<NotificationDoc>(NOTIFICATIONS_COLLECTION)
      .findOne({ orderId: stored._id, type: "shipped", channel: "sms" });
    expect(shipped?.vars).toMatchObject({ courier: "Blue Dart", awb: "77432209187" });
  });

  it("delivers without cash collected, leaving codCollectedAt unset", async () => {
    const staff = await staffCtx();
    const o = await seedOrder({
      status: "shipped",
      shipment: { courier: "Delhivery", awb: "DL12345", trackingUrl: null },
    });
    const res = await actOnOrder({
      number: o.number,
      body: body({ action: "deliver", cashCollected: false, expectedRev: 0 }),
      staff,
      now: clock.now(),
    });
    expect(res.ok).toBe(true);
    expect((await reread(o)).payment.codCollectedAt).toBeNull();
    expect(await audits("order.cod_collected")).toEqual([]);
  });
});

describe("ship input", () => {
  it("refuses a bad courier or an http link in the schema, before any read; the order is unchanged", async () => {
    const o = await seedOrder({ status: "packed" });
    for (const bad of [
      { ...SHIP, courier: "O'Neil" },
      { ...SHIP, trackingUrl: "http://www.bluedart.com/t?awb=1" },
    ]) {
      expect(() => body({ ...bad, expectedRev: 0 })).toThrow();
    }
    const stored = await reread(o);
    expect(stored).toEqual(o);
    expect(await outbox(o)).toEqual([]);
  });
});

describe("stale screens and double clicks", () => {
  it("lets one of two parallel cancels of a paid order through: one refund, one history entry, one message pair each", async () => {
    const [a, b] = [await staffCtx(), await staffCtx()];
    const o = await seedPaid("confirmed");
    const act = (staff: StaffContext) =>
      actOnOrder({
        number: o.number,
        body: body({ action: "cancel", reason: "customer_request", expectedRev: o.rev }),
        staff,
        now: clock.now(),
      });
    const results = await Promise.all([act(a), act(b)]);
    const ok = results.filter((r) => r.ok);
    const lost = results.filter((r) => !r.ok);
    expect(ok).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(["stale", "conflict"]).toContain(lost[0] && !lost[0].ok ? lost[0].error : "");

    const stored = await reread(o);
    expect(stored.status).toBe("cancelled");
    expect(stored.cancel).toMatchObject({ reason: "customer_request", by: "staff" });
    expect(stored.statusHistory).toHaveLength(1);
    const refunds = await fakeRefunds();
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({ receipt: `rf_${o.number}` });
    expect(await audits("order.status")).toHaveLength(1);
    // The fake gateway processes the refund at once: one cancelled and one refunded pair.
    expect(await outbox(stored)).toEqual([
      "cancelled:email",
      "cancelled:sms",
      "refunded:email",
      "refunded:sms",
    ]);
    const winner = ok[0]!;
    if (!winner.ok) throw new Error("unreachable");
    expect(["requested", "processed"]).toContain(winner.refund);
  });

  it("answers a repeat of a committed cancel with stale and the fresh order, with no second refund", async () => {
    const staff = await staffCtx();
    const o = await seedPaid("confirmed");
    const input = {
      number: o.number,
      body: body({ action: "cancel", reason: "out_of_stock", expectedRev: o.rev }),
      staff,
      now: clock.now(),
    };
    expect((await actOnOrder(input)).ok).toBe(true);
    const again = await actOnOrder(input);
    expect(again).toMatchObject({ ok: false, error: "stale" });
    if (again.ok || !again.order) throw new Error("expected the fresh order");
    expect(again.order.status).toBe("cancelled");
    expect(await fakeRefunds()).toHaveLength(1);
  });

  it("answers a ship with an old expectedRev after a hold with stale and the fresh order", async () => {
    const staff = await staffCtx();
    const o = await seedOrder({ status: "packed" });
    const held = await actOnOrder({
      number: o.number,
      body: body({ action: "hold", reason: "rx_query", expectedRev: o.rev }),
      staff,
      now: clock.now(),
    });
    expect(held.ok).toBe(true);
    const res = await actOnOrder({
      number: o.number,
      body: body({ ...SHIP, expectedRev: o.rev }),
      staff,
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: false, error: "stale" });
    if (res.ok || !res.order) throw new Error("expected the fresh order");
    expect(res.order.status).toBe("on_hold");
    expect(res.order.rev).toBe(o.rev + 1);
    expect((await reread(o)).shipment).toBeNull();
  });

  it("answers an unknown number with not_found", async () => {
    const res = await actOnOrder({
      number: "AAR-2611-99999",
      body: body({ action: "pack", expectedRev: 0 }),
      staff: await staffCtx(),
      now: clock.now(),
    });
    expect(res).toEqual({ ok: false, error: "not_found" });
  });
});

describe("hold", () => {
  it("puts an order on hold for an Rx query: one status row and an on_hold message pair", async () => {
    const staff = await staffCtx();
    const o = await seedOrder({ status: "confirmed" });
    const res = await actOnOrder({
      number: o.number,
      body: body({ action: "hold", reason: "rx_query", expectedRev: 0 }),
      staff,
      now: clock.now(),
    });
    expect(res.ok).toBe(true);
    const stored = await reread(o);
    expect(stored.status).toBe("on_hold");
    expect(stored.statusHistory.at(-1)).toMatchObject({ reason: "rx_query", by: "staff" });
    expect(await outbox(stored)).toEqual(["on_hold:email", "on_hold:sms"]);
  });

  it("refuses a hold on an order that needs no Rx (R8), writing nothing", async () => {
    const staff = await staffCtx();
    const o = await seedOrder({ rxRequired: false, rxId: null });
    const res = await actOnOrder({
      number: o.number,
      body: body({ action: "hold", reason: "rx_query", expectedRev: 0 }),
      staff,
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: false, error: "rx_not_required" });
    expect(await reread(o)).toEqual(o);
    expect(await outbox(o)).toEqual([]);
    expect(await audits("order.status")).toEqual([]);
  });

  it("offers hold only for an order that needs an Rx, and dates the auto-cancel of a hold", async () => {
    const needs = await seedOrder();
    const none = await seedOrder({ rxRequired: false, rxId: null });
    expect(offeredActions(needs)).toEqual(["confirm", "hold", "cancel"]);
    expect(offeredActions(none)).toEqual(["confirm", "cancel"]);
    expect(holdAutoCancelAt(needs)).toBeNull();

    const at = new Date("2026-11-27T05:00:00Z");
    const held = await seedOrder({
      status: "on_hold",
      statusHistory: [{ from: "placed", to: "on_hold", at, by: "staff", reason: "rx_query" }],
    });
    expect(holdAutoCancelAt(held)).toEqual(new Date(at.getTime() + ON_HOLD_TTL_MS));
  });

  it("offers cod_collected for a delivered, uncollected COD order only", async () => {
    const cod = await seedOrder({ status: "delivered" });
    expect(offeredActions(cod)).toEqual(["cod_collected"]);
    const collected = await seedOrder({
      status: "delivered",
      payment: { ...cod.payment, codCollectedAt: clock.now() },
    });
    expect(offeredActions(collected)).toEqual([]);
    expect(offeredActions(await seedPaid("delivered"))).toEqual([]);
  });

  it("lets staff confirm or cancel an order the store held on an unapproved Rx", async () => {
    const staff = await staffCtx();
    const at = clock.now();
    const mk = () =>
      seedOrder({
        status: "on_hold",
        statusHistory: [
          { from: "placed", to: "on_hold", at, by: "system", reason: "prescription_not_approved" },
        ],
      });
    const [a, b] = [await mk(), await mk()];
    expect(
      (
        await actOnOrder({
          number: a.number,
          body: body({ action: "confirm", expectedRev: 0 }),
          staff,
          now: clock.now(),
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await actOnOrder({
          number: b.number,
          body: body({ action: "cancel", reason: "prescription_not_approved", expectedRev: 0 }),
          staff,
          now: clock.now(),
        })
      ).ok,
    ).toBe(true);
  });
});

describe("cancel", () => {
  it("refuses a cancel from packed with invalid_transition, writing nothing", async () => {
    const o = await seedOrder({ status: "packed" });
    const res = await actOnOrder({
      number: o.number,
      body: body({ action: "cancel", reason: "other", expectedRev: 0 }),
      staff: await staffCtx(),
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: false, error: "invalid_transition" });
    expect(await reread(o)).toEqual(o);
    expect(await audits("order.status")).toEqual([]);
    expect(await outbox(o)).toEqual([]);
  });

  it("refuses a plain cancel of an unpaid order whose payment checks are blocked (use cancel_unpaid), and does not offer it", async () => {
    const o = await seedOrder({
      status: "pending_payment",
      rxId: null,
      rxRequired: false,
      payment: {
        method: "prepaid",
        status: "pending",
        gatewayOrderId: "order_blocked1",
        paymentId: null,
        paidAt: null,
        codCollectedAt: null,
        refund: null,
        checkBlocked: true,
      },
    });
    expect(offeredActions(o)).not.toContain("cancel");
    const res = await actOnOrder({
      number: o.number,
      body: body({ action: "cancel", reason: "payment_not_completed", expectedRev: 0 }),
      staff: await staffCtx(),
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: false, error: "use_cancel_unpaid" });
    expect(await reread(o)).toEqual(o);
    expect(await audits("order.status")).toEqual([]);
    // Without the block, the plain cancel of an unpaid order is still offered.
    const free = await seedOrder({
      status: "pending_payment",
      rxId: null,
      rxRequired: false,
      payment: { ...o.payment, gatewayOrderId: "order_free1", checkBlocked: false },
    });
    expect(offeredActions(free)).toContain("cancel");
  });

  it.each(["prescription_not_approved", "customer_request"] as const)(
    "a staff cancel (%s) of an unpaid order on a rejected prescription tells the customer once",
    async (reason) => {
      const rx = await seedRx(new ObjectId(), { status: "rejected" });
      const o = await seedOrder({
        userId: rx.userId,
        rxId: rx._id,
        status: "pending_payment",
        payment: {
          method: "prepaid",
          status: "pending",
          gatewayOrderId: `order_left_${reason}`,
          paymentId: null,
          paidAt: null,
          codCollectedAt: null,
          refund: null,
        },
      });
      const res = await actOnOrder({
        number: o.number,
        body: body({ action: "cancel", reason, note: "Called them", expectedRev: 0 }),
        staff: await staffCtx(),
        now: clock.now(),
      });
      expect(res).toMatchObject({ ok: true });
      const after = await reread(o);
      expect(after.cancel).toEqual({
        reason: "prescription_rejected",
        note: "Called them",
        by: "staff",
      });
      expect(await outbox(after)).toEqual(["rx_rejected:email", "rx_rejected:sms"]);
    },
  );

  it("cancels a paid duplicate prepaid order with the ordinary reason and refunds it (O17)", async () => {
    const staff = await staffCtx();
    const o = await seedPaid("placed");
    const res = await actOnOrder({
      number: o.number,
      body: body({ action: "cancel", reason: "customer_request", expectedRev: 0 }),
      staff,
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: true });
    expect(await fakeRefunds()).toHaveLength(1);
    expect((await reread(o)).payment.status).toBe("refunded");
  });

  it("cancels an unpaid COD order with no refund, storing the note", async () => {
    const staff = await staffCtx();
    const o = await seedOrder();
    const res = await actOnOrder({
      number: o.number,
      body: body({
        action: "cancel",
        reason: "undeliverable",
        note: "No such lane",
        expectedRev: 0,
      }),
      staff,
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: true, refund: null });
    expect((await reread(o)).cancel).toEqual({
      reason: "undeliverable",
      note: "No such lane",
      by: "staff",
    });
    expect(await fakeRefunds()).toEqual([]);
  });

  it("answers refund: failed when the refund throws, leaving the due refund to the cron", async () => {
    const staff = await staffCtx();
    const o = await seedPaid("confirmed");
    setDepsForTests({
      payments: {
        ...fake,
        fetchPayment: async () => {
          throw new Error("gateway down");
        },
      },
    });
    const res = await actOnOrder({
      number: o.number,
      body: body({ action: "cancel", reason: "customer_request", expectedRev: 0 }),
      staff,
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: true });
    if (!res.ok) throw new Error(res.error);
    expect(res.refund).toBe("failed");
    const stored = await reread(o);
    expect(stored.status).toBe("cancelled");
    expect(stored.payment.status).toBe("refund_pending");
  });
});

describe("deliver and COD cash", () => {
  it("refuses cashCollected on a prepaid order with not_cod, writing nothing", async () => {
    const o = await seedPaid("shipped");
    const res = await actOnOrder({
      number: o.number,
      body: body({ action: "deliver", cashCollected: true, expectedRev: 0 }),
      staff: await staffCtx(),
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: false, error: "not_cod" });
    expect(await reread(o)).toEqual(o);
  });

  it("records the cash after delivery once: one order.cod_collected row, then already_collected", async () => {
    const staff = await staffCtx();
    const o = await seedOrder({
      status: "shipped",
      shipment: { courier: "DTDC", awb: "D1234", trackingUrl: null },
    });
    const delivered = await actOnOrder({
      number: o.number,
      body: body({ action: "deliver", cashCollected: false, expectedRev: 0 }),
      staff,
      now: clock.now(),
    });
    expect(delivered.ok).toBe(true);
    const later = new Date(clock.now().getTime() + 3_600_000);
    const res = await actOnOrder({
      number: o.number,
      body: body({ action: "cod_collected", expectedRev: 1 }),
      staff,
      now: later,
    });
    expect(res).toMatchObject({ ok: true, refund: null });
    const stored = await reread(o);
    expect(stored.payment.codCollectedAt).toEqual(later);
    expect(stored.rev).toBe(2);
    expect(stored.status).toBe("delivered");
    const rows = await audits("order.cod_collected");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor: staff.actor,
      target: { type: "order", id: o._id.toHexString() },
    });

    for (const expectedRev of [2, 1]) {
      expect(
        await actOnOrder({
          number: o.number,
          body: body({ action: "cod_collected", expectedRev }),
          staff,
          now: later,
        }),
      ).toMatchObject({ ok: false, error: "already_collected" });
    }
    expect(await audits("order.cod_collected")).toHaveLength(1);
    expect((await reread(o)).rev).toBe(2);
  });

  it("refuses cod_collected on a prepaid or an undelivered order", async () => {
    const staff = await staffCtx();
    const prepaid = await seedPaid("shipped");
    expect(
      await actOnOrder({
        number: prepaid.number,
        body: body({ action: "cod_collected", expectedRev: 0 }),
        staff,
        now: clock.now(),
      }),
    ).toMatchObject({ ok: false, error: "not_cod" });
    const cod = await seedOrder({ status: "shipped" });
    expect(
      await actOnOrder({
        number: cod.number,
        body: body({ action: "cod_collected", expectedRev: 0 }),
        staff,
        now: clock.now(),
      }),
    ).toMatchObject({ ok: false, error: "invalid_transition" });
  });

  it("lets one of two parallel cod_collected through", async () => {
    const [a, b] = [await staffCtx(), await staffCtx()];
    const o = await seedOrder({ status: "delivered" });
    const act = (staff: StaffContext) =>
      actOnOrder({
        number: o.number,
        body: body({ action: "cod_collected", expectedRev: 0 }),
        staff,
        now: clock.now(),
      });
    const results = await Promise.all([act(a), act(b)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await audits("order.cod_collected")).toHaveLength(1);
  });
});

describe("rollback and logging", () => {
  it("leaves no audit row or message when the Rx guard refuses a pack", async () => {
    const staff = await staffCtx();
    const rx = await seedRx(new ObjectId(), { status: "rejected" });
    const o = await seedOrder({ status: "confirmed", userId: rx.userId, rxId: rx._id });
    const res = await actOnOrder({
      number: o.number,
      body: body({ action: "pack", expectedRev: 0 }),
      staff,
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: false, error: "rx_not_valid" });
    expect(await reread(o)).toEqual(o);
    expect(await audits("order.status")).toEqual([]);
    expect(await outbox(o)).toEqual([]);
  });

  it("logs no AWB, tracking link, note or address", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    const staff = await staffCtx();
    const o = await seedOrder({ status: "packed" });
    await actOnOrder({
      number: o.number,
      body: body({ ...SHIP, expectedRev: 0 }),
      staff,
      now: clock.now(),
    });
    const paid = await seedPaid("confirmed");
    setDepsForTests({
      payments: {
        ...fake,
        fetchPayment: async () => {
          throw new Error("gateway down at 1 Test Street");
        },
      },
    });
    await actOnOrder({
      number: paid.number,
      body: body({ action: "cancel", reason: "other", note: "Secret note text", expectedRev: 0 }),
      staff,
      now: clock.now(),
    });
    const logged = spies.map((s) => JSON.stringify(s.mock.calls)).join("");
    for (const secret of [
      "77432209187",
      "bluedart.com",
      "Secret note text",
      "Test Street",
      "Test Area",
      "9876543210",
    ]) {
      expect(logged).not.toContain(secret);
    }
  });
});
