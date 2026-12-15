import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as MISMATCHES } from "@/app/api/admin/queues/mismatches/route";
import { POST as RESOLVE } from "@/app/api/admin/queues/mismatches/resolve/route";
import { dashboardCounts } from "@/server/admin/orders";
import { requireStaff, type StaffContext } from "@/server/admin/guard";
import { listOpenMismatches, ResolveMismatchBody, resolveMismatch } from "@/server/admin/queues";
import type { AuditEntry } from "@/server/audit";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import type { StaffRole } from "@/server/auth/users";
import { USERS_COLLECTION } from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import { ORDERS_COLLECTION, type OrderDoc } from "@/server/orders/orders";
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
    expect(await listOpenMismatches()).toEqual([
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
    expect(await listOpenMismatches()).toHaveLength(1);
    expect(await audits("payment.mismatch_resolved")).toHaveLength(0);

    await fake.refund({
      paymentId: dupId,
      amountPaise: order.totals.payablePaise,
      receipt: "by_hand",
    });
    expect(await resolveMismatch({ body, staff, now: clock.now() })).toEqual({ ok: true });
    expect(await listOpenMismatches()).toEqual([]);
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
    expect(await listOpenMismatches()).toHaveLength(1);

    expect(
      await resolveMismatch({
        body: ResolveMismatchBody.parse({ ...base, why: "duplicate_report" }),
        staff: admin,
        now: clock.now(),
      }),
    ).toEqual({ ok: true });
    expect(await listOpenMismatches()).toEqual([]);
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
