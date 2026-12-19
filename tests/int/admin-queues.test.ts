import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as MISMATCHES } from "@/app/api/admin/queues/mismatches/route";
import { POST as RESOLVE } from "@/app/api/admin/queues/mismatches/resolve/route";
import { POST as REFUND } from "@/app/api/admin/orders/[number]/refund/route";
import { POST as PAYMENT_CHECK } from "@/app/api/admin/orders/[number]/payment-check/route";
import { dashboardCounts } from "@/server/admin/orders";
import { requireStaff, type StaffContext } from "@/server/admin/guard";
import {
  listOpenMismatches,
  PaymentCheckBody,
  RefundActionBody,
  resolveBlockedRefund,
  resolvePaymentCheck,
  ResolveMismatchBody,
  resolveMismatch,
} from "@/server/admin/queues";
import type { AuditEntry } from "@/server/audit";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import type { StaffRole } from "@/server/auth/users";
import { USERS_COLLECTION } from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import { NOTIFICATIONS_COLLECTION, type NotificationDoc } from "@/server/notifications/outbox";
import { ORDERS_COLLECTION, setRefundedExternally, type OrderDoc } from "@/server/orders/orders";
import { capturePayment } from "@/server/orders/payment";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import {
  createFakePayments,
  FAKE_GATEWAY_COLLECTION,
  simulateFakePayment,
} from "@/server/providers/fake-payments";
import { GatewayError, type PaymentGateway } from "@/server/providers/types";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { getReq, jsonPost } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder } from "../helpers/orders";
import { seedStaff } from "../helpers/staff";

/** The payment mismatch, blocked-check and blocked-refund queues (Task D8). */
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
  clock = installClock("2026-12-15T05:00:00Z");
  await clearCollections(
    ORDERS_COLLECTION,
    PRESCRIPTIONS_COLLECTION,
    AUDIT,
    USERS_COLLECTION,
    SESSIONS_COLLECTION,
    RATE_LIMITS_COLLECTION,
    FAKE_GATEWAY_COLLECTION,
    NOTIFICATIONS_COLLECTION,
  );
  fake = createFakePayments();
  setDepsForTests({ payments: fake });
});
afterEach(() => vi.restoreAllMocks());

const db = async () => getDb();
const reread = async (o: OrderDoc) =>
  (await (await db()).collection<OrderDoc>(ORDERS_COLLECTION).findOne({ _id: o._id }))!;
const audits = async (action: AuditEntry["action"]) =>
  (await db()).collection<AuditEntry>(AUDIT).find({ action }).toArray();

async function staffAs(role: StaffRole): Promise<StaffContext & { cookie: string }> {
  const { cookie } = await seedStaff(role);
  const staff = await requireStaff(
    new Request("http://localhost/api/admin/queues/mismatches", { headers: { cookie } }),
    "queues.act",
  );
  return { ...staff, cookie };
}

/** A prepaid `pending_payment` order with a fake gateway order, as the cron would find it. */
async function pendingOrder(overrides: Partial<OrderDoc> = {}): Promise<OrderDoc> {
  const base = await seedOrder({ status: "pending_payment" });
  const { gatewayOrderId } = await fake.createOrder({
    amountPaise: base.totals.payablePaise,
    receipt: base.number,
    notes: {},
  });
  const order: OrderDoc = {
    ...base,
    payment: { ...base.payment, method: "prepaid", gatewayOrderId },
    ...overrides,
  };
  await (await db()).collection<OrderDoc>(ORDERS_COLLECTION).replaceOne({ _id: base._id }, order);
  return order;
}
const pay = (o: OrderDoc, outcome: "captured" | "authorized" = "captured") =>
  simulateFakePayment({ gatewayOrderId: o.payment.gatewayOrderId!, outcome });

/** A placed order and a second captured payment on its gateway order, reported `reports` times. */
async function duplicatePayment(reports = 3) {
  const order = await pendingOrder();
  const first = await pay(order);
  await capturePayment({ order, paymentId: first.paymentId, source: "checkout", now: clock.now() });
  const dup = await pay(order);
  for (let n = 0; n < reports; n++) {
    await capturePayment({ order, paymentId: dup.paymentId, source: "webhook", now: clock.now() });
  }
  return { order: await reread(order), dupId: dup.paymentId };
}

describe("ResolveMismatchBody", () => {
  it("takes the two resolutions, strictly", () => {
    const ok = { orderId: "a".repeat(24), paymentId: "pay_abc123", resolution: "no_refund_needed" };
    expect(ResolveMismatchBody.safeParse(ok).success).toBe(true);
    expect(ResolveMismatchBody.safeParse({ ...ok, why: "test_payment" }).success).toBe(true);
    expect(ResolveMismatchBody.safeParse({ ...ok, why: "because" }).success).toBe(false);
    expect(ResolveMismatchBody.safeParse({ ...ok, resolution: "refunded" }).success).toBe(false);
    expect(ResolveMismatchBody.safeParse({ ...ok, paymentId: "order_1" }).success).toBe(false);
    expect(ResolveMismatchBody.safeParse({ ...ok, orderId: "xyz" }).success).toBe(false);
    expect(ResolveMismatchBody.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });
});

describe("the mismatch queue", () => {
  it("lists a duplicate captured payment once, however often it was reported", async () => {
    const { order, dupId } = await duplicatePayment(3);
    expect((await listOpenMismatches()).rows).toEqual([
      {
        orderNumber: order.number,
        orderId: order._id.toHexString(),
        paymentId: dupId,
        reason: "state",
        source: "webhook",
        amountPaise: order.totals.payablePaise,
        expectedPaise: order.totals.payablePaise,
        at: clock.now(),
      },
    ]);
    expect(await audits("payment.mismatch")).toHaveLength(1);
    expect((await dashboardCounts(clock.now())).queues.mismatches).toBe(1);
  });

  it("refunded_in_dashboard needs the gateway to show the refund, then closes the row once", async () => {
    const { order, dupId } = await duplicatePayment();
    const staff = await staffAs("operations");
    const body = ResolveMismatchBody.parse({
      orderId: order._id.toHexString(),
      paymentId: dupId,
      resolution: "refunded_in_dashboard",
    });

    expect(await resolveMismatch({ body, staff, now: clock.now() })).toEqual({
      ok: false,
      error: "not_refunded_at_gateway",
    });
    expect((await listOpenMismatches()).rows).toHaveLength(1);
    expect(await audits("payment.mismatch_resolved")).toHaveLength(0);

    await fake.refund({
      paymentId: dupId,
      amountPaise: order.totals.payablePaise,
      receipt: "by_hand",
    });
    expect(await resolveMismatch({ body, staff, now: clock.now() })).toEqual({ ok: true });
    expect((await listOpenMismatches()).rows).toEqual([]);
    expect((await dashboardCounts(clock.now())).queues.mismatches).toBe(0);
    const rows = await audits("payment.mismatch_resolved");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor: staff.actor,
      target: { type: "order", id: order._id.toHexString() },
      meta: { paymentId: dupId, resolution: "refunded_in_dashboard" },
      dedupeKey: `payment.mismatch_resolved:${order._id.toHexString()}:${dupId}`,
    });

    expect(await resolveMismatch({ body, staff, now: clock.now() })).toEqual({
      ok: false,
      error: "already_resolved",
    });
    expect(await audits("payment.mismatch_resolved")).toHaveLength(1);
  });

  it("a partly refunded payment is not refunded in full", async () => {
    const { order, dupId } = await duplicatePayment();
    const full = await fake.fetchPayment(dupId);
    setDepsForTests({
      payments: {
        ...fake,
        fetchPayment: async () => ({ ...full, amountRefundedPaise: full.amountPaise - 1 }),
      },
    });
    const res = await resolveMismatch({
      body: ResolveMismatchBody.parse({
        orderId: order._id.toHexString(),
        paymentId: dupId,
        resolution: "refunded_in_dashboard",
      }),
      staff: await staffAs("operations"),
      now: clock.now(),
    });
    expect(res).toEqual({ ok: false, error: "not_refunded_at_gateway" });
  });

  it("no_refund_needed is for an admin and needs a reason", async () => {
    const { order, dupId } = await duplicatePayment();
    const base = {
      orderId: order._id.toHexString(),
      paymentId: dupId,
      resolution: "no_refund_needed",
    };
    const opsRes = await resolveMismatch({
      body: ResolveMismatchBody.parse({ ...base, why: "test_payment" }),
      staff: await staffAs("operations"),
      now: clock.now(),
    });
    expect(opsRes).toEqual({ ok: false, error: "forbidden" });

    const admin = await staffAs("admin");
    expect(
      await resolveMismatch({
        body: ResolveMismatchBody.parse(base),
        staff: admin,
        now: clock.now(),
      }),
    ).toEqual({ ok: false, error: "why_required" });
    expect((await listOpenMismatches()).rows).toHaveLength(1);

    expect(
      await resolveMismatch({
        body: ResolveMismatchBody.parse({ ...base, why: "duplicate_report" }),
        staff: admin,
        now: clock.now(),
      }),
    ).toEqual({ ok: true });
    expect((await listOpenMismatches()).rows).toEqual([]);
    expect((await audits("payment.mismatch_resolved"))[0]).toMatchObject({
      actor: admin.actor,
      meta: { resolution: "no_refund_needed", why: "duplicate_report" },
    });
  });

  it("answers not_found for a payment with no open mismatch, and gateway_unavailable on an outage", async () => {
    const { order, dupId } = await duplicatePayment();
    const staff = await staffAs("operations");
    const resolution = "refunded_in_dashboard" as const;
    const unknown = ResolveMismatchBody.parse({
      orderId: order._id.toHexString(),
      paymentId: "pay_never_reported",
      resolution,
    });
    expect(await resolveMismatch({ body: unknown, staff, now: clock.now() })).toEqual({
      ok: false,
      error: "not_found",
    });

    setDepsForTests({
      payments: {
        ...fake,
        fetchPayment: async () => {
          throw new GatewayError("unavailable");
        },
      },
    });
    const body = ResolveMismatchBody.parse({
      orderId: order._id.toHexString(),
      paymentId: dupId,
      resolution,
    });
    expect(await resolveMismatch({ body, staff, now: clock.now() })).toEqual({
      ok: false,
      error: "gateway_unavailable",
    });
    expect(await audits("payment.mismatch_resolved")).toHaveLength(0);
  });

  it("serves the list to operations and admin, refuses a pharmacist, and resolves over HTTP", async () => {
    const { order, dupId } = await duplicatePayment();
    const { cookie: pharmCookie } = await seedStaff("pharmacist");
    expect(
      (await MISMATCHES(getReq("/api/admin/queues/mismatches", { cookie: pharmCookie }))).status,
    ).toBe(403);
    expect((await MISMATCHES(getReq("/api/admin/queues/mismatches"))).status).toBe(401);

    const ops = await staffAs("operations");
    const listed = await MISMATCHES(getReq("/api/admin/queues/mismatches", { cookie: ops.cookie }));
    expect(listed.status).toBe(200);
    const { rows } = (await listed.json()) as {
      rows: { paymentId: string; orderNumber: string }[];
    };
    expect(rows).toMatchObject([{ paymentId: dupId, orderNumber: order.number }]);

    const send = (body: unknown, cookie = ops.cookie) =>
      RESOLVE(jsonPost("/api/admin/queues/mismatches/resolve", body, { cookie }));
    const mk = { orderId: order._id.toHexString(), paymentId: dupId };
    expect((await send({ ...mk, resolution: "refunded_in_dashboard", extra: 1 })).status).toBe(400);
    expect((await send({ ...mk, resolution: "no_refund_needed", why: "other" })).status).toBe(403);
    const early = await send({ ...mk, resolution: "refunded_in_dashboard" });
    expect([early.status, ((await early.json()) as { error: string }).error]).toEqual([
      409,
      "not_refunded_at_gateway",
    ]);
    await fake.refund({
      paymentId: dupId,
      amountPaise: order.totals.payablePaise,
      receipt: "by_hand",
    });
    expect((await send({ ...mk, resolution: "refunded_in_dashboard" })).status).toBe(200);
    expect((await send({ ...mk, resolution: "refunded_in_dashboard" })).status).toBe(409);
    expect(
      (
        await send({
          orderId: "f".repeat(24),
          paymentId: dupId,
          resolution: "refunded_in_dashboard",
        })
      ).status,
    ).toBe(404);
  });
});

const ctx = (number: string) => ({ params: Promise.resolve({ number }) });
const setOrder = async (o: OrderDoc, set: Record<string, unknown>) =>
  (await db()).collection<OrderDoc>(ORDERS_COLLECTION).updateOne({ _id: o._id }, { $set: set });

/** A prepaid order the cron gave up on after six failed checks (`checkBlocked`). */
async function blockedCheck(): Promise<OrderDoc> {
  const order = await pendingOrder();
  await setOrder(order, { "payment.checkBlocked": true, "payment.checkErrors": 6, rev: 4 });
  return reread(order);
}
const check = (o: OrderDoc, action: "recheck" | "cancel_unpaid", expectedRev = o.rev) =>
  PaymentCheckBody.parse({ action, expectedRev });

describe("a blocked unpaid check", () => {
  it("recheck places the order when the gateway shows a captured payment, and unblocks it", async () => {
    const order = await blockedCheck();
    const { paymentId } = await pay(order);
    const staff = await staffAs("operations");
    expect((await dashboardCounts(clock.now())).queues.checkBlocked).toBe(1);

    const res = await resolvePaymentCheck({
      number: order.number,
      body: check(order, "recheck"),
      staff,
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: true, outcome: "placed", order: { status: "placed" } });
    const after = await reread(order);
    expect(after.payment).toMatchObject({
      status: "paid",
      paymentId,
      checkBlocked: false,
      checkErrors: 0,
    });
    const paid = await audits("payment.paid");
    expect(paid).toHaveLength(1);
    expect(paid[0]).toMatchObject({ actor: staff.actor, meta: { source: "staff" } });
    expect((await dashboardCounts(clock.now())).queues.checkBlocked).toBe(0);
  });

  it("any capture of a blocked order unblocks it in the same write, not only the staff's", async () => {
    const order = await blockedCheck();
    const { paymentId } = await pay(order);
    await capturePayment({ order, paymentId, source: "webhook", now: clock.now() });
    expect((await reread(order)).payment).toMatchObject({ checkBlocked: false, checkErrors: 0 });
  });

  it("recheck with no captured payment releases the order to the cron", async () => {
    const order = await blockedCheck();
    await pay(order, "authorized");
    const staff = await staffAs("operations");
    const res = await resolvePaymentCheck({
      number: order.number,
      body: check(order, "recheck"),
      staff,
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: true, outcome: "released" });
    const after = await reread(order);
    expect(after.status).toBe("pending_payment");
    expect(after.payment).toMatchObject({ checkBlocked: false, checkErrors: 0 });
    expect(after.rev).toBe(order.rev + 1);
    const rows = await audits("payment.check_resolved");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor: staff.actor, meta: { action: "released" } });
  });

  it("cancel_unpaid cancels the order with the payment_not_completed reason", async () => {
    const order = await blockedCheck();
    const staff = await staffAs("operations");
    const res = await resolvePaymentCheck({
      number: order.number,
      body: check(order, "cancel_unpaid"),
      staff,
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: true, outcome: "cancelled", order: { status: "cancelled" } });
    const after = await reread(order);
    expect(after.cancel).toEqual({ reason: "payment_not_completed", note: null, by: "staff" });
    expect(await audits("order.status")).toHaveLength(1);
    expect((await audits("payment.check_resolved"))[0]).toMatchObject({
      actor: staff.actor,
      meta: { action: "cancelled" },
    });
    expect((await dashboardCounts(clock.now())).queues.checkBlocked).toBe(0);
  });

  it("cancel_unpaid on a rejected prescription says so, and tells the customer once", async () => {
    const order = await blockedCheck();
    await (
      await db()
    )
      .collection("prescriptions")
      .updateOne({ _id: order.rxId! }, { $set: { status: "rejected" } });
    const res = await resolvePaymentCheck({
      number: order.number,
      body: check(order, "cancel_unpaid"),
      staff: await staffAs("operations"),
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: true, outcome: "cancelled" });
    expect((await reread(order)).cancel).toEqual({
      reason: "prescription_rejected",
      note: null,
      by: "staff",
    });
    const sent = await (
      await db()
    )
      .collection("notifications")
      .find({ orderId: order._id })
      .toArray();
    expect(sent.map((n) => `${n.type}:${n.channel}`).sort()).toEqual([
      "rx_rejected:email",
      "rx_rejected:sms",
    ]);
  });

  it("answers stale for another rev, not_blocked for an order that is not blocked, and writes nothing", async () => {
    const order = await blockedCheck();
    const staff = await staffAs("operations");
    for (const action of ["recheck", "cancel_unpaid"] as const) {
      const res = await resolvePaymentCheck({
        number: order.number,
        body: check(order, action, order.rev - 1),
        staff,
        now: clock.now(),
      });
      expect(res).toMatchObject({ ok: false, error: "stale", order: { rev: order.rev } });
    }
    expect(await reread(order)).toEqual(order);
    const open = await pendingOrder();
    expect(
      await resolvePaymentCheck({
        number: open.number,
        body: check(open, "recheck"),
        staff,
        now: clock.now(),
      }),
    ).toMatchObject({ ok: false, error: "not_blocked" });
    expect(
      await resolvePaymentCheck({
        number: "AAR-2612-99999",
        body: check(open, "recheck"),
        staff,
        now: clock.now(),
      }),
    ).toEqual({ ok: false, error: "not_found" });
    expect(await audits("payment.check_resolved")).toHaveLength(0);
  });

  it("recheck reports every captured payment: one places the order, each other is a mismatch row", async () => {
    const order = await blockedCheck();
    const first = await pay(order);
    const second = await pay(order);
    const staff = await staffAs("operations");
    const res = await resolvePaymentCheck({
      number: order.number,
      body: check(order, "recheck"),
      staff,
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: true, outcome: "placed", order: { status: "placed" } });
    const after = await reread(order);
    expect(after.payment).toMatchObject({ paymentId: first.paymentId, checkBlocked: false });
    const rows = (await listOpenMismatches()).rows;
    expect(rows).toMatchObject([{ paymentId: second.paymentId, reason: "state", source: "staff" }]);
    expect(await audits("payment.paid")).toHaveLength(1);
    // Asking again changes nothing: the order is no longer blocked and the mismatch stays one row.
    expect(
      await resolvePaymentCheck({
        number: order.number,
        body: check(after, "recheck"),
        staff,
        now: clock.now(),
      }),
    ).toMatchObject({ ok: false, error: "not_blocked" });
    expect(await audits("payment.mismatch")).toHaveLength(1);
  });

  it("recheck still records a later payment when the gateway fails for it after the order was placed", async () => {
    const order = await blockedCheck();
    const first = await pay(order);
    const second = await pay(order);
    const third = await pay(order);
    setDepsForTests({
      payments: {
        ...fake,
        fetchPayment: async (id) => {
          if (id === second.paymentId) throw new GatewayError("unavailable");
          return fake.fetchPayment(id);
        },
      },
    });
    const staff = await staffAs("operations");
    const res = await resolvePaymentCheck({
      number: order.number,
      body: check(order, "recheck"),
      staff,
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: true, outcome: "placed" });
    expect((await reread(order)).payment.paymentId).toBe(first.paymentId);
    const open = (await listOpenMismatches()).rows.map((r) => r.paymentId).sort();
    expect(open).toEqual([second.paymentId, third.paymentId].sort());
    expect((await listOpenMismatches()).rows[0]).toMatchObject({
      reason: "state",
      source: "staff",
    });

    // A repeat adds nothing: the order is placed, and the same rows would be deduped anyway.
    setDepsForTests({ payments: fake });
    const again = await resolvePaymentCheck({
      number: order.number,
      body: check(await reread(order), "recheck"),
      staff,
      now: clock.now(),
    });
    expect(again).toMatchObject({ ok: false, error: "not_blocked" });
    expect(await audits("payment.mismatch")).toHaveLength(2);
  });

  it("recheck records each payment it could not fetch with the reason the cron would give", async () => {
    const order = await blockedCheck();
    await pay(order);
    const wrongAmount = await simulateFakePayment({
      gatewayOrderId: order.payment.gatewayOrderId!,
      outcome: "captured",
      amountPaise: order.totals.payablePaise + 100,
    });
    const partlyRefunded = await pay(order);
    setDepsForTests({
      payments: {
        ...fake,
        fetchOrderPayments: async (id) =>
          (await fake.fetchOrderPayments(id)).map((p) =>
            p.id === partlyRefunded.paymentId ? { ...p, amountRefundedPaise: 1 } : p,
          ),
        fetchPayment: async (id) => {
          if (id === wrongAmount.paymentId || id === partlyRefunded.paymentId) {
            throw new GatewayError("unavailable");
          }
          return fake.fetchPayment(id);
        },
      },
    });
    const res = await resolvePaymentCheck({
      number: order.number,
      body: check(order, "recheck"),
      staff: await staffAs("operations"),
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: true, outcome: "placed" });
    const reasons = Object.fromEntries(
      (await listOpenMismatches()).rows.map((r) => [r.paymentId, r.reason]),
    );
    expect(reasons).toEqual({
      [wrongAmount.paymentId]: "amount",
      [partlyRefunded.paymentId]: "refunded",
    });
  });

  it("recheck treats a payment that became a refund (a concurrent cancel) like a placed one", async () => {
    const order = await blockedCheck();
    const first = await pay(order);
    const second = await pay(order);
    setDepsForTests({
      payments: {
        ...fake,
        fetchOrderPayments: async (id) => {
          const listed = await fake.fetchOrderPayments(id);
          // The order is cancelled between the listing and the capture.
          await setOrder(order, {
            status: "cancelled",
            cancel: { reason: "payment_not_completed", note: null, by: "system" },
          });
          return listed;
        },
        fetchPayment: async (id) => {
          if (id === second.paymentId) throw new GatewayError("unavailable");
          return fake.fetchPayment(id);
        },
      },
    });
    const res = await resolvePaymentCheck({
      number: order.number,
      body: check(order, "recheck"),
      staff: await staffAs("operations"),
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: true, outcome: "refunding" });
    expect((await reread(order)).payment.paymentId).toBe(first.paymentId);
    expect(await FAKE_REFUNDS()).toHaveLength(1);
    expect((await listOpenMismatches()).rows).toMatchObject([
      { paymentId: second.paymentId, reason: "state" },
    ]);
  });

  it("recheck treats a gateway that does not know the order as holding no payment", async () => {
    const order = await blockedCheck();
    setDepsForTests({
      payments: {
        ...fake,
        fetchOrderPayments: async () => {
          throw new GatewayError("not_found");
        },
      },
    });
    expect(
      await resolvePaymentCheck({
        number: order.number,
        body: check(order, "recheck"),
        staff: await staffAs("operations"),
        now: clock.now(),
      }),
    ).toMatchObject({ ok: true, outcome: "released" });
  });

  it("cancel_unpaid asks the gateway first: a captured payment or an outage cancels nothing", async () => {
    const order = await blockedCheck();
    const staff = await staffAs("operations");
    await pay(order);
    const refused = await resolvePaymentCheck({
      number: order.number,
      body: check(order, "cancel_unpaid"),
      staff,
      now: clock.now(),
    });
    expect(refused).toMatchObject({
      ok: false,
      error: "payment_captured",
      order: { rev: order.rev },
    });
    expect(await reread(order)).toEqual(order);

    setDepsForTests({
      payments: {
        ...fake,
        fetchOrderPayments: async () => {
          throw new GatewayError("unavailable");
        },
      },
    });
    expect(
      await resolvePaymentCheck({
        number: order.number,
        body: check(order, "cancel_unpaid"),
        staff,
        now: clock.now(),
      }),
    ).toEqual({ ok: false, error: "gateway_unavailable" });
    expect(await reread(order)).toEqual(order);
    expect(await audits("payment.check_resolved")).toHaveLength(0);
  });

  it("recheck on a gateway outage changes nothing, and logs no amount", async () => {
    for (const m of ["log", "warn", "error"] as const)
      vi.spyOn(console, m).mockImplementation(() => {});
    const order = await blockedCheck();
    setDepsForTests({
      payments: {
        ...fake,
        fetchOrderPayments: async () => {
          throw new GatewayError("unavailable");
        },
      },
    });
    const res = await resolvePaymentCheck({
      number: order.number,
      body: check(order, "recheck"),
      staff: await staffAs("operations"),
      now: clock.now(),
    });
    expect(res).toEqual({ ok: false, error: "gateway_unavailable" });
    expect(await reread(order)).toEqual(order);

    // A payment of another amount is a mismatch: the order stays blocked and the row is the queue's.
    setDepsForTests({ payments: fake });
    await simulateFakePayment({
      gatewayOrderId: order.payment.gatewayOrderId!,
      outcome: "captured",
      amountPaise: order.totals.payablePaise + 100,
    });
    const odd = await resolvePaymentCheck({
      number: order.number,
      body: check(order, "recheck"),
      staff: await staffAs("operations"),
      now: clock.now(),
    });
    expect(odd).toMatchObject({ ok: true, outcome: "mismatch" });
    expect((await reread(order)).payment.checkBlocked).toBe(true);
    expect((await listOpenMismatches()).rows).toMatchObject([
      { reason: "amount", source: "staff" },
    ]);
    const logged = [console.log, console.warn, console.error].flatMap((f) =>
      vi.mocked(f).mock.calls.map((c) => c.join(" ")),
    );
    expect(logged.length).toBeGreaterThan(0);
    for (const line of logged) {
      // The `amount` reason code is fine; a paise value, its key or a rupee sign is not.
      expect(line).not.toMatch(/paise|₹|amountPaise/i);
      expect(line).not.toContain(String(order.totals.payablePaise));
      expect(line).not.toContain(String(order.totals.payablePaise + 100));
    }
  });

  it("serves POST /api/admin/orders/[number]/payment-check to operations only", async () => {
    const order = await blockedCheck();
    const ops = await staffAs("operations");
    const { cookie: pharm } = await seedStaff("pharmacist");
    const url = `/api/admin/orders/${order.number}/payment-check`;
    const send = (body: unknown, cookie = ops.cookie) =>
      PAYMENT_CHECK(jsonPost(url, body, { cookie }), ctx(order.number));
    expect((await send({ action: "recheck", expectedRev: order.rev }, pharm)).status).toBe(403);
    expect((await send({ action: "recheck" })).status).toBe(400);
    const stale = await send({ action: "recheck", expectedRev: 0 });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      error: "stale",
      order: { number: order.number, rev: order.rev },
    });
    const ok = await send({ action: "cancel_unpaid", expectedRev: order.rev });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ outcome: "cancelled", order: { status: "cancelled" } });
    expect(
      (
        await PAYMENT_CHECK(
          jsonPost("/api/admin/orders/nope/payment-check", {}, { cookie: ops.cookie }),
          ctx("nope"),
        )
      ).status,
    ).toBe(404);
  });
});

describe("the open mismatch list and count", () => {
  it("count and list agree, ignore malformed rows, and say when the list is cut", async () => {
    const audit = (await db()).collection(AUDIT);
    const order = await pendingOrder();
    const good = (n: number) => ({
      at: new Date(clock.now().getTime() + n),
      action: "payment.mismatch",
      actor: { type: "system" },
      target: { type: "order", id: order._id.toHexString() },
      meta: {
        source: "webhook",
        reason: "state",
        paymentId: `pay_x${n}`,
        amountPaise: 1,
        expectedPaise: 1,
      },
      dedupeKey: `payment.mismatch:${order._id.toHexString()}:pay_x${n}`,
    });
    await audit.insertMany([
      good(1),
      // Malformed: an unknown reason, a missing payment id, a target that is not an order id.
      { ...good(2), meta: { ...good(2).meta, reason: "other" }, dedupeKey: "k2" },
      {
        ...good(3),
        meta: { source: "webhook", reason: "state", amountPaise: 1, expectedPaise: 1 },
        dedupeKey: "k3",
      },
      { ...good(4), target: { type: "order", id: "not-an-id" }, dedupeKey: "k4" },
    ]);
    const listed = await listOpenMismatches();
    expect(listed).toMatchObject({ truncated: false, rows: [{ paymentId: "pay_x1" }] });
    expect((await dashboardCounts(clock.now())).queues.mismatches).toBe(1);

    await audit.insertMany(Array.from({ length: 500 }, (_, n) => good(10 + n)));
    const cut = await listOpenMismatches();
    expect(cut.rows).toHaveLength(500);
    expect(cut.truncated).toBe(true);
    expect((await dashboardCounts(clock.now())).queues.mismatches).toBe(501);
    expect(cut.rows[0]!.paymentId).toBe("pay_x1");
  });
});

// --- Blocked refunds ---------------------------------------------------------------------------

const FAKE_REFUNDS = async () =>
  (await db()).collection(FAKE_GATEWAY_COLLECTION).find({ type: "refund" }).toArray();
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

/**
 * A prepaid order paid through the fake, then cancelled, whose refund the system blocked for
 * `reason`. `amountPaise` is what the gateway captured (the total unless given).
 */
async function blockedRefund(
  reason: "rejected" | "payments_disabled" | "already_refunded" | "amount_mismatch",
  amountPaise?: number,
): Promise<{ order: OrderDoc; paymentId: string; amountPaise: number }> {
  const order = await pendingOrder();
  const sim = await simulateFakePayment({
    gatewayOrderId: order.payment.gatewayOrderId!,
    outcome: "captured",
    amountPaise,
  });
  await setOrder(order, {
    status: "cancelled",
    cancel: { reason: "ordered_by_mistake", note: null, by: "customer" },
    "payment.status": "refund_pending",
    "payment.paymentId": sim.paymentId,
    "payment.paidAt": clock.now(),
    "payment.refund": {
      id: null,
      claimUntil: null,
      requestedAt: null,
      processedAt: null,
      blocked: reason,
    },
    rev: 7,
  });
  return {
    order: await reread(order),
    paymentId: sim.paymentId,
    amountPaise: amountPaise ?? order.totals.payablePaise,
  };
}
const refundAction = (
  o: OrderDoc,
  b: { action: "retry" | "mark_refunded"; refundId?: string },
  expectedRev = o.rev,
) => RefundActionBody.parse({ ...b, expectedRev });
const act = async (o: OrderDoc, body: ReturnType<typeof refundAction>, staff: StaffContext) =>
  resolveBlockedRefund({ number: o.number, body, staff, now: clock.now() });

describe("a blocked refund", () => {
  it("retry on a rejected refund unblocks it and refunds once", async () => {
    const { order } = await blockedRefund("rejected");
    const staff = await staffAs("operations");
    expect((await dashboardCounts(clock.now())).queues.refundsBlocked).toBe(1);

    const res = await act(order, refundAction(order, { action: "retry" }), staff);
    expect(res).toMatchObject({ ok: true, refund: "processed" });
    expect(await FAKE_REFUNDS()).toHaveLength(1);
    const after = await reread(order);
    expect(after.payment.status).toBe("refunded");
    expect(after.payment.refund).toMatchObject({ blocked: null });
    expect(after.payment.refund!.id).toMatch(/^rfnd_fake_/);
    const retry = await audits("refund.retry");
    expect(retry).toHaveLength(1);
    expect(retry[0]).toMatchObject({ actor: staff.actor, meta: { reason: "rejected" } });
    expect(await audits("refund.processed")).toHaveLength(1);
    expect(await outbox(order)).toEqual(["refunded:email", "refunded:sms"]);
    expect((await dashboardCounts(clock.now())).queues.refundsBlocked).toBe(0);
  });

  it("retry on a payments_disabled refund that is refused again leaves it blocked", async () => {
    const { order } = await blockedRefund("payments_disabled");
    setDepsForTests({
      payments: {
        ...fake,
        refund: async () => {
          throw new GatewayError("payments_disabled");
        },
      },
    });
    const res = await act(order, refundAction(order, { action: "retry" }), await staffAs("admin"));
    expect(res).toMatchObject({ ok: true, refund: "blocked" });
    expect((await reread(order)).payment.refund).toMatchObject({ blocked: "payments_disabled" });
    expect(await FAKE_REFUNDS()).toHaveLength(0);
  });

  it("never retries an already_refunded or amount_mismatch refund", async () => {
    const staff = await staffAs("operations");
    for (const reason of ["already_refunded", "amount_mismatch"] as const) {
      const { order } = await blockedRefund(reason);
      const res = await act(order, refundAction(order, { action: "retry" }), staff);
      expect(res).toEqual({ ok: false, error: "not_retryable", order });
      expect(await reread(order)).toEqual(order);
    }
    expect(await audits("refund.retry")).toHaveLength(0);
    expect(await FAKE_REFUNDS()).toHaveLength(0);
  });

  it("a rejected refund refunded by hand meanwhile: retry makes no second refund and ends already_refunded", async () => {
    const { order, paymentId, amountPaise } = await blockedRefund("rejected");
    await fake.refund({ paymentId, amountPaise, receipt: "by_hand" });
    const res = await act(
      order,
      refundAction(order, { action: "retry" }),
      await staffAs("operations"),
    );
    expect(res).toMatchObject({ ok: true, refund: "blocked" });
    expect((await reread(order)).payment.refund).toMatchObject({ blocked: "already_refunded" });
    expect(await FAKE_REFUNDS()).toHaveLength(1);
  });

  it("mark_refunded records a refund made in the gateway dashboard, once, with its message", async () => {
    const { order, paymentId, amountPaise } = await blockedRefund("already_refunded");
    const { refundId } = await fake.refund({ paymentId, amountPaise, receipt: "by_hand" });
    const staff = await staffAs("operations");
    const body = refundAction(order, { action: "mark_refunded", refundId });

    const res = await act(order, body, staff);
    expect(res).toMatchObject({ ok: true, refund: null, order: { rev: order.rev + 1 } });
    const after = await reread(order);
    expect(after.payment.status).toBe("refunded");
    expect(after.payment.refund).toEqual({
      id: refundId,
      claimUntil: null,
      requestedAt: null,
      processedAt: clock.now(),
      blocked: null,
    });
    const resolved = await audits("refund.resolved");
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({
      actor: staff.actor,
      target: { type: "order", id: order._id.toHexString() },
      meta: {
        reason: "already_refunded",
        amountPaise: amountPaise,
        totalPaise: order.totals.payablePaise,
      },
    });
    expect(await outbox(order)).toEqual(["refunded:email", "refunded:sms"]);

    // A repeat of the same screen is stale and writes nothing more.
    expect(await act(order, body, staff)).toMatchObject({ ok: false, error: "stale" });
    expect(await audits("refund.resolved")).toHaveLength(1);
    expect(await outbox(order)).toHaveLength(2);
    // The store refuses an out-of-date write by itself, too.
    expect(
      await setRefundedExternally({
        orderId: order._id,
        rev: order.rev,
        refundId: "rfnd_byhand_2",
        refundedPaise: amountPaise,
        now: clock.now(),
        actor: staff.actor,
      }),
    ).toBeNull();
  });

  it("mark_refunded for an amount_mismatch needs the captured amount refunded", async () => {
    const odd = await blockedRefund("amount_mismatch", 12_345);
    const staff = await staffAs("operations");
    const guess = refundAction(odd.order, { action: "mark_refunded", refundId: "rfnd_byhand_1" });
    expect(await act(odd.order, guess, staff)).toMatchObject({
      ok: false,
      error: "not_refunded_at_gateway",
    });
    const { refundId } = await fake.refund({
      paymentId: odd.paymentId,
      amountPaise: 12_345,
      receipt: "by_hand",
    });
    // The amount recorded is what the gateway refunded (the captured 12345), not the order total.
    const body = refundAction(odd.order, { action: "mark_refunded", refundId });
    expect(await act(odd.order, body, staff)).toMatchObject({ ok: true });
    expect((await audits("refund.resolved"))[0]!.meta).toEqual({
      reason: "amount_mismatch",
      amountPaise: 12_345,
      totalPaise: odd.order.totals.payablePaise,
    });
  });

  it("mark_refunded needs the entered refund id to be a processed refund of this payment", async () => {
    const { order, paymentId, amountPaise } = await blockedRefund("already_refunded");
    const other = await blockedRefund("already_refunded");
    const real = await fake.refund({ paymentId, amountPaise, receipt: "by_hand" });
    const elsewhere = await fake.refund({
      paymentId: other.paymentId,
      amountPaise: other.amountPaise,
      receipt: "by_hand",
    });
    const staff = await staffAs("operations");
    const mark = (refundId: string) => refundAction(order, { action: "mark_refunded", refundId });
    // A typo, and another payment's refund, are not this payment's refund.
    for (const refundId of ["rfnd_typo_1", elsewhere.refundId]) {
      expect(await act(order, mark(refundId), staff)).toMatchObject({
        ok: false,
        error: "refund_not_found",
      });
    }
    // One the gateway still reports pending is not done yet.
    setDepsForTests({
      payments: {
        ...fake,
        fetchRefund: async (p, r) => ({ ...(await fake.fetchRefund(p, r)), status: "pending" }),
      },
    });
    expect(await act(order, mark(real.refundId), staff)).toMatchObject({
      ok: false,
      error: "refund_not_processed",
    });
    expect(await reread(order)).toEqual(order);
    expect(await audits("refund.resolved")).toHaveLength(0);
    expect(await outbox(order)).toEqual([]);
    setDepsForTests({ payments: fake });
    expect(await act(order, mark(real.refundId), staff)).toMatchObject({ ok: true });
  });

  it("mark_refunded with no refund at the gateway writes nothing", async () => {
    const { order } = await blockedRefund("already_refunded");
    const staff = await staffAs("operations");
    const body = refundAction(order, { action: "mark_refunded", refundId: "rfnd_byhand_1" });
    expect(await act(order, body, staff)).toMatchObject({
      ok: false,
      error: "not_refunded_at_gateway",
    });
    expect(await reread(order)).toEqual(order);
    expect(await audits("refund.resolved")).toHaveLength(0);
    expect(await outbox(order)).toEqual([]);

    setDepsForTests({
      payments: {
        ...fake,
        fetchPayment: async () => {
          throw new GatewayError("unavailable");
        },
      },
    });
    expect(await act(order, body, staff)).toEqual({ ok: false, error: "gateway_unavailable" });
    expect(await reread(order)).toEqual(order);
  });

  it("mark_refunded answers gateway_unavailable when the refund itself cannot be read (D24 Minor 7)", async () => {
    const { order, paymentId, amountPaise } = await blockedRefund("already_refunded");
    const real = await fake.refund({ paymentId, amountPaise, receipt: "by_hand" });
    const staff = await staffAs("operations");
    setDepsForTests({
      payments: {
        ...fake,
        fetchRefund: async () => {
          throw new GatewayError("unavailable");
        },
      },
    });
    const body = refundAction(order, { action: "mark_refunded", refundId: real.refundId });
    expect(await act(order, body, staff)).toEqual({ ok: false, error: "gateway_unavailable" });
    expect(await reread(order)).toEqual(order);
    expect(await audits("refund.resolved")).toHaveLength(0);
    expect(await outbox(order)).toEqual([]);
    setDepsForTests({ payments: fake });
  });

  it("refuses mark_refunded without an id or on a refund that is not markable, and a stale screen", async () => {
    const staff = await staffAs("operations");
    const { order } = await blockedRefund("already_refunded");
    expect(await act(order, refundAction(order, { action: "mark_refunded" }), staff)).toMatchObject(
      { ok: false, error: "refund_id_required" },
    );
    const rejected = (await blockedRefund("rejected")).order;
    const mark = refundAction(rejected, { action: "mark_refunded", refundId: "rfnd_byhand_1" });
    expect(await act(rejected, mark, staff)).toMatchObject({ ok: false, error: "not_markable" });

    const open = await pendingOrder();
    expect(await act(open, refundAction(open, { action: "retry" }), staff)).toMatchObject({
      ok: false,
      error: "not_blocked",
    });
    expect(
      await resolveBlockedRefund({
        number: "AAR-2612-99999",
        body: refundAction(open, { action: "retry" }),
        staff,
        now: clock.now(),
      }),
    ).toEqual({ ok: false, error: "not_found" });

    for (const b of [{ action: "retry" }, mark] as const) {
      const target = b.action === "retry" ? rejected : order;
      const res = await act(target, { ...b, expectedRev: target.rev - 1 } as never, staff);
      expect(res).toMatchObject({ ok: false, error: "stale", order: { rev: target.rev } });
    }
    expect(await reread(rejected)).toEqual(rejected);
    expect(await FAKE_REFUNDS()).toHaveLength(0);
  });

  it("takes only the two actions, strictly, with a refund id of the gateway's shape", () => {
    expect(RefundActionBody.safeParse({ action: "retry", expectedRev: 0 }).success).toBe(true);
    expect(RefundActionBody.safeParse({ action: "retry" }).success).toBe(false);
    expect(RefundActionBody.safeParse({ action: "x", expectedRev: 0 }).success).toBe(false);
    expect(
      RefundActionBody.safeParse({ action: "mark_refunded", refundId: "pay_1", expectedRev: 0 })
        .success,
    ).toBe(false);
    expect(RefundActionBody.safeParse({ action: "retry", expectedRev: 0, extra: 1 }).success).toBe(
      false,
    );
  });

  it("serves POST /api/admin/orders/[number]/refund to operations only", async () => {
    const { order } = await blockedRefund("rejected");
    const ops = await staffAs("operations");
    const { cookie: pharm } = await seedStaff("pharmacist");
    const send = (body: unknown, cookie = ops.cookie) =>
      REFUND(
        jsonPost(`/api/admin/orders/${order.number}/refund`, body, { cookie }),
        ctx(order.number),
      );
    expect((await send({ action: "retry", expectedRev: order.rev }, pharm)).status).toBe(403);
    expect((await send({ action: "mark_refunded", refundId: "bad", expectedRev: 1 })).status).toBe(
      400,
    );
    const stale = await send({ action: "retry", expectedRev: 0 });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: "stale", order: { rev: order.rev } });
    const mark = await send({
      action: "mark_refunded",
      refundId: "rfnd_x1",
      expectedRev: order.rev,
    });
    expect([mark.status, ((await mark.json()) as { error: string }).error]).toEqual([
      409,
      "not_markable",
    ]);
    const ok = await send({ action: "retry", expectedRev: order.rev });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ refund: "processed", order: { status: "cancelled" } });
  });
});
