import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as RETURN } from "@/app/api/admin/orders/[number]/return/route";
import { dashboardCounts } from "@/server/admin/orders";
import { resolveBlockedRefund } from "@/server/admin/queues";
import { actOnReturn, ReturnBody } from "@/server/admin/returns";
import { requireStaff, type StaffContext } from "@/server/admin/guard";
import type { AuditEntry } from "@/server/audit";
import { USERS_COLLECTION } from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import { NOTIFICATIONS_COLLECTION } from "@/server/notifications/outbox";
import {
  decideReturn,
  ORDERS_COLLECTION,
  settleReturn,
  type OrderDoc,
} from "@/server/orders/orders";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import {
  FAKE_GATEWAY_COLLECTION,
  createFakePayments,
  simulateFakePayment,
} from "@/server/providers/fake-payments";
import { GatewayError, type PaymentGateway } from "@/server/providers/types";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder } from "../helpers/orders";
import { jsonPost } from "../helpers/http";
import { seedStaff } from "../helpers/staff";

/**
 * `hooks.afterRead` runs once after `findOrderByNumber` returns: a test uses it to commit another
 * write between `actOnReturn`'s read and its conditional write, forcing the lost-race branch.
 */
const hooks = vi.hoisted(() => ({ afterRead: null as null | (() => Promise<void>) }));
vi.mock("@/server/orders/orders", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/orders/orders")>();
  return {
    ...actual,
    findOrderByNumber: async (...args: Parameters<typeof actual.findOrderByNumber>) => {
      const order = await actual.findOrderByNumber(...args);
      const hook = hooks.afterRead;
      hooks.afterRead = null;
      await hook?.();
      return order;
    },
  };
});

/** Staff returns (Task D9): open one on a delivered order, decide it, refund an approved one. */
const AUDIT = "audit_logs";
const HOUR = 3_600_000;
let clock: ReturnType<typeof installClock>;
let fake: PaymentGateway;
let gatewayRefunds: number;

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
  delivered = clock.now();
  await clearCollections(
    USERS_COLLECTION,
    ORDERS_COLLECTION,
    PRESCRIPTIONS_COLLECTION,
    AUDIT,
    NOTIFICATIONS_COLLECTION,
    FAKE_GATEWAY_COLLECTION,
  );
  fake = createFakePayments();
  gatewayRefunds = 0;
  installGateway(fake);
});
afterEach(() => vi.restoreAllMocks());

function installGateway(g: PaymentGateway): void {
  setDepsForTests({
    payments: {
      ...g,
      refund: (i) => {
        gatewayRefunds += 1;
        return g.refund(i);
      },
    },
  });
}

async function staffCtx(): Promise<StaffContext> {
  const { cookie } = await seedStaff("operations");
  return requireStaff(
    new Request("http://localhost/api/admin/orders/x/return", { headers: { cookie } }),
    "returns.act",
  );
}

const db = async () => getDb();
const reread = async (o: OrderDoc) =>
  (await (await db()).collection<OrderDoc>(ORDERS_COLLECTION).findOne({ _id: o._id }))!;
const audits = async (action: AuditEntry["action"]) =>
  (await db()).collection<AuditEntry>(AUDIT).find({ action }).toArray();
const fakeRefunds = async () =>
  (await db()).collection(FAKE_GATEWAY_COLLECTION).find({ type: "refund" }).toArray();
const body = (b: unknown) => ReturnBody.parse(b);

/** The time the seeded orders were delivered (the clock's start). */
let delivered: Date;
const T = () => delivered;

/** An order delivered at T, paid through the fake gateway when prepaid, COD otherwise. */
async function seedDelivered(
  method: "prepaid" | "cod" = "prepaid",
  status: OrderDoc["status"] = "delivered",
): Promise<OrderDoc> {
  const base = await seedOrder();
  const statusHistory = [{ from: "shipped" as const, to: status, at: T(), by: "staff" as const }];
  let payment: OrderDoc["payment"] = { ...base.payment, method: "cod" };
  if (method === "prepaid") {
    const { gatewayOrderId } = await fake.createOrder({
      amountPaise: base.totals.payablePaise,
      receipt: base.number,
      notes: {},
    });
    const { paymentId } = await simulateFakePayment({ gatewayOrderId, outcome: "captured" });
    payment = {
      method: "prepaid",
      status: "paid",
      gatewayOrderId,
      paymentId,
      paidAt: T(),
      codCollectedAt: null,
      refund: null,
    };
  }
  const order: OrderDoc = { ...base, status, payment, statusHistory };
  await (await db()).collection<OrderDoc>(ORDERS_COLLECTION).replaceOne({ _id: base._id }, order);
  // openReturn refuses an order whose customer is gone (erased, H16 m13): the customer exists.
  // (seedOrder already made one with both channels; this only makes sure it exists.)
  await (
    await db()
  )
    .collection(USERS_COLLECTION)
    .updateOne(
      { _id: base.userId },
      { $setOnInsert: { role: "customer", createdAt: T() } },
      { upsert: true },
    );
  return order;
}

const openBody = (o: OrderDoc, hours: number, extra: object = {}) =>
  body({
    action: "open",
    reason: "damaged",
    reportedAt: new Date(T().getTime() + hours * HOUR).toISOString(),
    expectedRev: o.rev,
    ...extra,
  });

/** Opens a return reported at T + 1 h, the clock moved to then. */
async function openReturn(o: OrderDoc, staff: StaffContext, note?: string): Promise<OrderDoc> {
  clock.advance(HOUR);
  const res = await actOnReturn({
    number: o.number,
    body: openBody(o, 1, note ? { note } : {}),
    staff,
    now: clock.now(),
  });
  if (!res.ok) throw new Error(res.error);
  return res.order;
}

describe("ReturnBody", () => {
  it("takes open, approve and reject, strictly, each with expectedRev", () => {
    const at = "2026-11-29T06:00:00.000Z";
    for (const b of [
      { action: "open", reason: "damaged", reportedAt: at, note: "Box crushed" },
      { action: "open", reason: "wrong_item", reportedAt: at },
      { action: "approve" },
      { action: "reject" },
      { action: "settle" },
    ]) {
      expect(ReturnBody.safeParse({ ...b, expectedRev: 0 }).success).toBe(true);
      expect(ReturnBody.safeParse(b).success).toBe(false);
      expect(ReturnBody.safeParse({ ...b, expectedRev: 0, extra: 1 }).success).toBe(false);
    }
    const open = { action: "open", reportedAt: at, expectedRev: 0 };
    expect(ReturnBody.safeParse({ ...open, reason: "changed_mind" }).success).toBe(false);
    expect(
      ReturnBody.safeParse({ ...open, reason: "damaged", reportedAt: "yesterday" }).success,
    ).toBe(false);
    expect(
      ReturnBody.safeParse({ ...open, reason: "damaged", note: "x".repeat(501) }).success,
    ).toBe(false);
  });
});

describe("a prepaid return", () => {
  it("opens inside 48 h, approves into refund_pending and refunds through executeRefund", async () => {
    const staff = await staffCtx();
    const o = await seedDelivered("prepaid");
    const opened = await openReturn(o, staff, "Strip torn on arrival");
    expect(opened.return).toMatchObject({
      reason: "damaged",
      status: "open",
      openedBy: staff.user._id,
      decidedAt: null,
      decidedBy: null,
      settlement: null,
      note: "Strip torn on arrival",
    });
    expect(opened.return?.reportedAt).toEqual(new Date(T().getTime() + HOUR));
    expect(opened.rev).toBe(o.rev + 1);
    expect(opened.payment.status).toBe("paid");
    const [openRow] = await audits("return.open");
    expect(openRow).toMatchObject({
      actor: staff.actor,
      target: { type: "order", id: o._id.toHexString() },
      meta: { reason: "damaged", reportedAt: new Date(T().getTime() + HOUR).toISOString() },
    });
    expect(JSON.stringify(openRow)).not.toContain("Strip torn");

    clock.advance(HOUR);
    const res = await actOnReturn({
      number: o.number,
      body: body({ action: "approve", expectedRev: opened.rev }),
      staff,
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: true });
    if (!res.ok) throw new Error(res.error);
    expect(["requested", "processed"]).toContain(res.refund);

    const stored = await reread(o);
    expect(stored.status).toBe("delivered");
    expect(stored.return).toMatchObject({
      status: "approved",
      settlement: "gateway",
      decidedAt: clock.now(),
      decidedBy: staff.user._id,
    });
    expect(stored.payment.refund?.id).toEqual(expect.any(String));
    const refunds = await fakeRefunds();
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({ receipt: `rf_${o.number}` });
    expect(gatewayRefunds).toBe(1);
    expect(await audits("refund.requested")).toHaveLength(1);
    const [decideRow] = await audits("return.decide");
    expect(decideRow).toMatchObject({
      actor: staff.actor,
      meta: { decision: "approve", settlement: "gateway" },
    });
  });

  it("leaves the order refund_pending, due, when the first refund call fails", async () => {
    const staff = await staffCtx();
    const o = await seedDelivered("prepaid");
    const opened = await openReturn(o, staff);
    installGateway({ ...fake, refund: async () => ({ refundId: "rfnd_x", status: "failed" }) });
    const res = await actOnReturn({
      number: o.number,
      body: body({ action: "approve", expectedRev: opened.rev }),
      staff,
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: true, refund: "failed" });
    const stored = await reread(o);
    expect(stored.payment).toMatchObject({
      status: "refund_pending",
      refund: { id: null, requestedAt: null, claimUntil: null },
    });
    expect(stored.return?.status).toBe("approved");
  });

  it("rejects without touching the payment, and the return cannot be reopened", async () => {
    const staff = await staffCtx();
    const o = await seedDelivered("prepaid");
    const opened = await openReturn(o, staff);
    const res = await actOnReturn({
      number: o.number,
      body: body({ action: "reject", expectedRev: opened.rev }),
      staff,
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: true, refund: null });
    const stored = await reread(o);
    expect(stored.return).toMatchObject({ status: "rejected", settlement: null });
    expect(stored.payment.status).toBe("paid");
    expect(stored.payment.refund).toBeNull();
    expect(gatewayRefunds).toBe(0);
    expect(await audits("return.decide")).toHaveLength(1);

    const again = await actOnReturn({
      number: o.number,
      body: openBody(stored, 1),
      staff,
      now: clock.now(),
    });
    expect(again).toMatchObject({ ok: false, error: "return_exists" });
  });
});

describe("the return window and the order's state", () => {
  it("accepts a report at T + 48 h and refuses T + 48 h + 1 ms", async () => {
    const staff = await staffCtx();
    const o = await seedDelivered();
    clock.advance(50 * HOUR);
    const at = (ms: number) =>
      body({
        action: "open",
        reason: "expired",
        reportedAt: new Date(T().getTime() + 48 * HOUR + ms).toISOString(),
        expectedRev: o.rev,
      });
    expect(
      await actOnReturn({ number: o.number, body: at(1), staff, now: clock.now() }),
    ).toMatchObject({ ok: false, error: "window_closed" });
    expect((await reread(o)).return).toBeUndefined();
    expect(
      await actOnReturn({ number: o.number, body: at(0), staff, now: clock.now() }),
    ).toMatchObject({ ok: true });
  });

  it("refuses a report before the delivery, or in the future", async () => {
    const staff = await staffCtx();
    const o = await seedDelivered();
    clock.advance(HOUR);
    expect(
      await actOnReturn({ number: o.number, body: openBody(o, -1), staff, now: clock.now() }),
    ).toMatchObject({ ok: false, error: "reported_before_delivery" });
    expect(
      await actOnReturn({ number: o.number, body: openBody(o, 2), staff, now: clock.now() }),
    ).toMatchObject({ ok: false, error: "reported_in_future" });
  });

  it("measures the window from the last delivered history entry", async () => {
    const staff = await staffCtx();
    const o = await seedDelivered();
    await (await db()).collection<OrderDoc>(ORDERS_COLLECTION).updateOne(
      { _id: o._id },
      {
        $set: {
          statusHistory: [
            {
              from: "shipped",
              to: "delivered",
              at: new Date(T().getTime() - 100 * HOUR),
              by: "staff",
            },
          ],
        },
      },
    );
    clock.advance(HOUR);
    expect(
      await actOnReturn({ number: o.number, body: openBody(o, 1), staff, now: clock.now() }),
    ).toMatchObject({ ok: false, error: "window_closed" });
  });

  it("refuses a shipped order, an unknown number and a stale rev", async () => {
    const staff = await staffCtx();
    const shipped = await seedDelivered("cod", "shipped");
    clock.advance(HOUR);
    expect(
      await actOnReturn({
        number: shipped.number,
        body: openBody(shipped, 1),
        staff,
        now: clock.now(),
      }),
    ).toMatchObject({ ok: false, error: "not_delivered" });
    expect(
      await actOnReturn({
        number: "AAR-2611-99999",
        body: openBody(shipped, 1),
        staff,
        now: clock.now(),
      }),
    ).toEqual({ ok: false, error: "not_found" });
    const o = await seedDelivered();
    expect(
      await actOnReturn({
        number: o.number,
        body: openBody({ ...o, rev: 5 }, 1),
        staff,
        now: clock.now(),
      }),
    ).toMatchObject({ ok: false, error: "stale" });
    expect((await reread(o)).return).toBeUndefined();
  });

  it("refuses customer_erased when the order's customer was erased, writing nothing (H16 m13)", async () => {
    const staff = await staffCtx();
    const o = await seedDelivered("cod");
    await (await db()).collection(USERS_COLLECTION).deleteOne({ _id: o.userId });
    clock.advance(HOUR);
    const res = await actOnReturn({
      number: o.number,
      body: openBody(o, 1),
      staff,
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: false, error: "customer_erased" });
    const row = await (await db()).collection<OrderDoc>(ORDERS_COLLECTION).findOne({ _id: o._id });
    expect(row?.return).toBeUndefined();
    expect(row?.rev).toBe(o.rev);
  });

  it("refuses a second open, and a decision with no open return", async () => {
    const staff = await staffCtx();
    const o = await seedDelivered();
    expect(
      await actOnReturn({
        number: o.number,
        body: body({ action: "approve", expectedRev: o.rev }),
        staff,
        now: clock.now(),
      }),
    ).toMatchObject({ ok: false, error: "no_open_return" });
    const opened = await openReturn(o, staff);
    expect(
      await actOnReturn({ number: o.number, body: openBody(opened, 1), staff, now: clock.now() }),
    ).toMatchObject({ ok: false, error: "return_exists" });
    const decided = await actOnReturn({
      number: o.number,
      body: body({ action: "reject", expectedRev: opened.rev }),
      staff,
      now: clock.now(),
    });
    if (!decided.ok) throw new Error(decided.error);
    expect(
      await actOnReturn({
        number: o.number,
        body: body({ action: "approve", expectedRev: decided.order.rev }),
        staff,
        now: clock.now(),
      }),
    ).toMatchObject({ ok: false, error: "no_open_return" });
    expect(gatewayRefunds).toBe(0);
  });

  it("lets only one of two concurrent approvals through, with one refund", async () => {
    const staff = await staffCtx();
    const o = await seedDelivered();
    const opened = await openReturn(o, staff);
    const go = () =>
      actOnReturn({
        number: o.number,
        body: body({ action: "approve", expectedRev: opened.rev }),
        staff,
        now: clock.now(),
      });
    const results = await Promise.all([go(), go()]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toMatchObject({ ok: false, error: "stale" });
    expect(await fakeRefunds()).toHaveLength(1);
    expect(await audits("return.decide")).toHaveLength(1);
  });
});

describe("a COD return", () => {
  it("approves as an offline settlement: payment unchanged, no gateway call", async () => {
    const staff = await staffCtx();
    const o = await seedDelivered("cod");
    const opened = await openReturn(o, staff);
    const res = await actOnReturn({
      number: o.number,
      body: body({ action: "approve", expectedRev: opened.rev }),
      staff,
      now: clock.now(),
    });
    expect(res).toMatchObject({ ok: true, refund: null });
    const stored = await reread(o);
    expect(stored.return).toMatchObject({ status: "approved", settlement: "offline" });
    expect(stored.payment).toEqual(o.payment);
    expect(gatewayRefunds).toBe(0);
    expect(await fakeRefunds()).toEqual([]);
    expect((await audits("return.decide"))[0]).toMatchObject({
      meta: { decision: "approve", settlement: "offline" },
    });
  });
});

describe("privacy of the note", () => {
  it("never logs the return note", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    const staff = await staffCtx();
    const o = await seedDelivered();
    const opened = await openReturn(o, staff, "SECRET-NOTE-9f3a");
    await actOnReturn({
      number: o.number,
      body: body({ action: "approve", expectedRev: opened.rev }),
      staff,
      now: clock.now(),
    });
    const logged = spies.flatMap((s) => s.mock.calls).map((c) => JSON.stringify(c));
    expect(logged.join("\n")).not.toContain("SECRET-NOTE-9f3a");
    const rows = await (await db()).collection(AUDIT).find({}).toArray();
    expect(JSON.stringify(rows)).not.toContain("SECRET-NOTE-9f3a");
  });
});

describe("POST /api/admin/orders/[number]/return", () => {
  const call = (cookie: string, number: string, b: unknown) =>
    RETURN(jsonPost(`/api/admin/orders/${number}/return`, b, { cookie }), {
      params: Promise.resolve({ number }),
    });

  it("opens and approves for operations, with the brief answer and a 409 for a closed window", async () => {
    const o = await seedDelivered("cod");
    clock.advance(HOUR);
    const { cookie } = await seedStaff("operations");
    const at = new Date(T().getTime() + HOUR).toISOString();
    const open = await call(cookie, o.number, {
      action: "open",
      reason: "expired",
      reportedAt: at,
      expectedRev: o.rev,
    });
    expect(open.status).toBe(200);
    const opened = await open.json();
    expect(opened).toMatchObject({ order: { number: o.number, rev: o.rev + 1 }, refund: null });
    expect(JSON.stringify(opened)).not.toContain("address");
    const again = await call(cookie, o.number, {
      action: "open",
      reason: "expired",
      reportedAt: at,
      expectedRev: o.rev + 1,
    });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: "return_exists" });
    const approve = await call(cookie, o.number, { action: "approve", expectedRev: o.rev + 1 });
    expect(approve.status).toBe(200);
    expect((await reread(o)).return?.settlement).toBe("offline");
    expect(
      (await call(cookie, "AAR-2611-99999", { action: "approve", expectedRev: 0 })).status,
    ).toBe(404);
  });

  it("answers the return state, and a stale rev as 409 with the fresh order brief", async () => {
    const o = await seedDelivered("cod");
    clock.advance(HOUR);
    const { cookie } = await seedStaff("operations");
    const at = new Date(T().getTime() + HOUR).toISOString();
    const open = await call(cookie, o.number, {
      action: "open",
      reason: "damaged",
      reportedAt: at,
      expectedRev: o.rev,
    });
    const opened = await open.json();
    expect(opened.order.return).toEqual({
      status: "open",
      reason: "damaged",
      settlement: null,
      settled: false,
    });
    const stale = await call(cookie, o.number, { action: "approve", expectedRev: o.rev });
    expect(stale.status).toBe(409);
    const body = await stale.json();
    expect(body).toMatchObject({ error: "stale", order: { number: o.number, rev: o.rev + 1 } });
    expect(JSON.stringify(body)).not.toContain("address");
    const approve = await call(cookie, o.number, { action: "approve", expectedRev: o.rev + 1 });
    expect((await approve.json()).order.return).toEqual({
      status: "approved",
      reason: "damaged",
      settlement: "offline",
      settled: false,
    });
  });

  it("is 403 for a pharmacist and 400 for a bad body, before any read", async () => {
    const pharmacist = await seedStaff("pharmacist");
    const { cookie } = await seedStaff("operations");
    const o = await seedDelivered("cod");
    const b = { action: "approve", expectedRev: o.rev };
    expect((await call(pharmacist.cookie, o.number, b)).status).toBe(403);
    expect((await call(cookie, o.number, { action: "refund", expectedRev: 0 })).status).toBe(400);
    const cross = await RETURN(
      jsonPost(`/api/admin/orders/${o.number}/return`, b, {
        cookie,
        origin: "https://evil.example",
      }),
      { params: Promise.resolve({ number: o.number }) },
    );
    expect(cross.status).toBe(403);
    expect((await reread(o)).return).toBeUndefined();
  });
});

const act = (o: OrderDoc, staff: StaffContext, b: unknown) =>
  actOnReturn({ number: o.number, body: body({ ...(b as object) }), staff, now: clock.now() });

/** A COD order delivered at T whose return is approved (offline), not yet settled. */
async function approvedCod(staff: StaffContext): Promise<OrderDoc> {
  const o = await seedDelivered("cod");
  const opened = await openReturn(o, staff);
  const res = await act(o, staff, { action: "approve", expectedRev: opened.rev });
  if (!res.ok) throw new Error(res.error);
  return res.order;
}

describe("settling a COD return (B-I1)", () => {
  it("records the cash-back once, with one return.settle row, and is idempotent", async () => {
    const staff = await staffCtx();
    const approved = await approvedCod(staff);
    expect(approved.return).toMatchObject({ settlement: "offline", settledAt: null });
    expect((await dashboardCounts(clock.now())).queues.returnsCashDue).toBe(1);

    clock.advance(HOUR);
    const res = await act(approved, staff, { action: "settle", expectedRev: approved.rev });
    expect(res).toMatchObject({ ok: true, refund: null });
    if (!res.ok) throw new Error(res.error);
    expect(res.order.return).toMatchObject({ settledAt: clock.now(), settledBy: staff.user._id });
    expect(res.order.payment).toEqual(approved.payment);
    const rows = await audits("return.settle");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor: staff.actor,
      target: { type: "order", id: approved._id.toHexString() },
      meta: { settlement: "offline" },
    });
    expect((await dashboardCounts(clock.now())).queues.returnsCashDue).toBe(0);

    // A repeat (even with the old rev: a double click) answers ok and writes nothing.
    const again = await act(approved, staff, { action: "settle", expectedRev: approved.rev });
    expect(again).toMatchObject({ ok: true });
    expect(await audits("return.settle")).toHaveLength(1);
    expect((await reread(approved)).rev).toBe(res.order.rev);
  });

  it("refuses an open, rejected or prepaid return, and a stale rev", async () => {
    const staff = await staffCtx();
    const cod = await seedDelivered("cod");
    const opened = await openReturn(cod, staff);
    expect(await act(cod, staff, { action: "settle", expectedRev: opened.rev })).toMatchObject({
      ok: false,
      error: "not_settleable",
    });
    const noReturn = await seedDelivered("cod");
    expect(await act(noReturn, staff, { action: "settle", expectedRev: 0 })).toMatchObject({
      ok: false,
      error: "not_settleable",
    });
    const prepaid = await seedDelivered("prepaid");
    const po = await openReturn(prepaid, staff);
    const decided = await act(prepaid, staff, { action: "approve", expectedRev: po.rev });
    if (!decided.ok) throw new Error(decided.error);
    expect(
      await act(prepaid, staff, { action: "settle", expectedRev: (await reread(prepaid)).rev }),
    ).toMatchObject({ ok: false, error: "not_settleable" });

    const approved = await approvedCod(staff);
    expect(
      await act(approved, staff, { action: "settle", expectedRev: approved.rev - 1 }),
    ).toMatchObject({ ok: false, error: "stale" });
    expect((await reread(approved)).return?.settledAt).toBeNull();
    expect(await audits("return.settle")).toHaveLength(0);
  });

  it("answers a settle that lost the race to another settle as a repeat, and one that lost to anything else as stale", async () => {
    const staff = await staffCtx();
    const approved = await approvedCod(staff);
    // The other settle commits between this one's read and its write.
    hooks.afterRead = async () => {
      await settleReturn({
        orderId: approved._id,
        rev: approved.rev,
        now: clock.now(),
        actor: staff.actor,
      });
    };
    const res = await act(approved, staff, { action: "settle", expectedRev: approved.rev });
    expect(res).toMatchObject({ ok: true, refund: null });
    expect(await audits("return.settle")).toHaveLength(1);

    const other = await approvedCod(staff);
    hooks.afterRead = async () => {
      await (
        await db()
      )
        .collection<OrderDoc>(ORDERS_COLLECTION)
        .updateOne({ _id: other._id }, { $inc: { rev: 1 } });
    };
    expect(await act(other, staff, { action: "settle", expectedRev: other.rev })).toMatchObject({
      ok: false,
      error: "stale",
    });
    expect((await reread(other)).return?.settledAt).toBeNull();
    expect(await audits("return.settle")).toHaveLength(1);
  });
});

describe("approving and refunding", () => {
  it("fails closed on a delivered prepaid order that is not paid, writing nothing", async () => {
    const staff = await staffCtx();
    const o = await seedDelivered("prepaid");
    const opened = await openReturn(o, staff);
    await (
      await db()
    )
      .collection<OrderDoc>(ORDERS_COLLECTION)
      .updateOne({ _id: o._id }, { $set: { "payment.status": "pending" } });
    const fresh = await reread(o);
    expect(await act(o, staff, { action: "approve", expectedRev: fresh.rev })).toMatchObject({
      ok: false,
      error: "not_refundable",
    });
    expect((await reread(o)).return?.status).toBe("open");
    expect(opened.return?.status).toBe("open");
    expect(await audits("return.decide")).toHaveLength(0);
    expect(gatewayRefunds).toBe(0);
  });

  it("answers failed when the refund call throws, leaving the approved return due for the cron", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const staff = await staffCtx();
    const o = await seedDelivered("prepaid");
    const opened = await openReturn(o, staff);
    installGateway({
      ...fake,
      refund: async () => {
        throw new Error("boom");
      },
    });
    const res = await act(o, staff, { action: "approve", expectedRev: opened.rev });
    expect(res).toMatchObject({ ok: true, refund: "failed" });
    const stored = await reread(o);
    expect(stored.return?.status).toBe("approved");
    expect(stored.payment).toMatchObject({ status: "refund_pending", refund: { id: null } });
  });

  it("composes with D8: a blocked return refund is retried through resolveBlockedRefund", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const staff = await staffCtx();
    const o = await seedDelivered("prepaid");
    const opened = await openReturn(o, staff);
    installGateway({
      ...fake,
      refund: async () => {
        throw new GatewayError("rejected");
      },
    });
    const res = await act(o, staff, { action: "approve", expectedRev: opened.rev });
    expect(res).toMatchObject({ ok: true, refund: "blocked" });
    const blocked = await reread(o);
    expect(blocked.payment.refund?.blocked).toBe("rejected");
    expect(blocked.status).toBe("delivered");

    installGateway(fake);
    const retry = await resolveBlockedRefund({
      number: o.number,
      body: { action: "retry", expectedRev: blocked.rev },
      staff,
      now: clock.now(),
    });
    expect(retry).toMatchObject({ ok: true });
    const after = await reread(o);
    expect(["requested", "processed"]).toContain(retry.ok ? retry.refund : null);
    expect(after.payment.refund?.id).toEqual(expect.any(String));
    expect(after.status).toBe("delivered");
    expect(await fakeRefunds()).toHaveLength(1);
  });
});

describe("decideReturn (store)", () => {
  it("fails closed for an unpaid prepaid order: null, nothing written", async () => {
    const staff = await staffCtx();
    const o = await seedDelivered("prepaid");
    const opened = await openReturn(o, staff);
    await (
      await db()
    )
      .collection<OrderDoc>(ORDERS_COLLECTION)
      .updateOne({ _id: o._id }, { $set: { "payment.status": "pending" } });
    const fresh = await reread(o);
    const res = await decideReturn({
      orderId: o._id,
      rev: fresh.rev,
      decision: "approve",
      now: clock.now(),
      actor: staff.actor,
    });
    expect(res).toBeNull();
    expect(await reread(o)).toEqual(fresh);
    expect(opened.return?.status).toBe("open");
    expect(await audits("return.decide")).toHaveLength(0);
  });
});
