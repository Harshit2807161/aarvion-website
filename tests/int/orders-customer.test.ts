import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as list } from "@/app/api/orders/route";
import { GET as detail } from "@/app/api/orders/[number]/route";
import { POST as cancel } from "@/app/api/orders/[number]/cancel/route";
import type { AuditEntry } from "@/server/audit";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { CARTS_COLLECTION } from "@/server/cart/carts";
import { CATEGORIES_COLLECTION, PRODUCTS_COLLECTION } from "@/server/catalogue/collections";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import { findOrderForUser, ORDERS_COLLECTION, type OrderDoc } from "@/server/orders/orders";
import type { OrderStatus } from "@/server/orders/status";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import {
  createFakePayments,
  FAKE_GATEWAY_COLLECTION,
  simulateFakePayment,
} from "@/server/providers/fake-payments";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { jsonReq } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder, seedShopper, type Shopper } from "../helpers/orders";

vi.mock("@/server/orders/orders", async (importOriginal) => {
  const m = await importOriginal<typeof import("@/server/orders/orders")>();
  return { ...m, findOrderForUser: vi.fn(m.findOrderForUser) };
});

/** The customer's order list, detail, cancel and re-order routes (Task O11). */
const AUDIT = "audit_logs";
const NOTE = "SECRET-cancel-note-9f3";
let clock: ReturnType<typeof installClock>;
let s: Shopper;
let logs: ReturnType<typeof vi.spyOn>[];

const ctx = (number: string) => ({ params: Promise.resolve({ number }) });
const get = (number: string, cookie: string | undefined = s.cookie) =>
  detail(jsonReq("GET", `/api/orders/${number}`, undefined, { cookie }), ctx(number));
const slide = () => clock.advance(2 * 60_000);
const cancelAs = (number: string, b: unknown = { reason: "change_address" }, cookie = s.cookie) =>
  cancel(jsonReq("POST", `/api/orders/${number}/cancel`, b, { cookie }), ctx(number));
const mine = (o: Partial<OrderDoc> = {}) => seedOrder({ userId: s.user._id, rxId: s.rx._id, ...o });
const stored = async (o: OrderDoc) =>
  (await (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION).findOne({ _id: o._id }))!;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reads arbitrary response JSON
const body = async (res: Response) => (await res.json()) as Record<string, any>;

beforeAll(async () => {
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  resetEnvForTests();
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  resetEnvForTests();
  resetDepsForTests();
  clock = installClock("2026-11-27T06:00:00Z");
  setDepsForTests({ payments: createFakePayments() });
  logs = (["log", "info", "warn", "error"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );
  await clearCollections(
    ...[PRODUCTS_COLLECTION, CATEGORIES_COLLECTION, CARTS_COLLECTION, ORDERS_COLLECTION],
    ...[PRESCRIPTIONS_COLLECTION, USERS_COLLECTION, SESSIONS_COLLECTION, RATE_LIMITS_COLLECTION],
    ...[AUDIT, FAKE_GATEWAY_COLLECTION],
  );
  s = await seedShopper();
});

/** A prepaid order paid through the fake gateway, still `placed`. */
async function paidPrepaid(): Promise<OrderDoc> {
  const base = await mine();
  const fake = createFakePayments();
  const { gatewayOrderId } = await fake.createOrder({
    amountPaise: base.totals.payablePaise,
    receipt: base.number,
    notes: {},
  });
  const { paymentId } = await simulateFakePayment({ gatewayOrderId, outcome: "captured" });
  await (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION).updateOne(
    { _id: base._id },
    {
      $set: {
        payment: {
          method: "prepaid",
          status: "paid",
          gatewayOrderId,
          paymentId,
          paidAt: clock.now(),
          codCollectedAt: null,
          refund: null,
        },
      },
    },
  );
  return base;
}

describe("GET /api/orders", () => {
  it("lists the user's orders newest first, never another user's, with the cookie slid", async () => {
    const old = await mine({ createdAt: new Date("2026-11-01T00:00:00Z") });
    const recent = await mine({ createdAt: new Date("2026-11-20T00:00:00Z") });
    await seedOrder({ userId: new ObjectId() });
    clock.advance(2 * 60_000);
    const res = await list(jsonReq("GET", "/api/orders", undefined, { cookie: s.cookie }));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("set-cookie")).toMatch(/^__Host-aarv_sid=/);
    const out = await body(res);
    expect(out.orders.map((o: { number: string }) => o.number)).toEqual([
      recent.number,
      old.number,
    ]);
    expect(out.orders[0]).toMatchObject({ status: "placed", itemsLabel: "Sacuwin 100 × 2" });
  });

  it("answers 401 without a session", async () => {
    expect((await list(jsonReq("GET", "/api/orders"))).status).toBe(401);
  });
});

describe("GET /api/orders/[number]", () => {
  it("returns the user's order with its timeline and its Rx view", async () => {
    const o = await mine();
    slide();
    const res = await get(o.number);
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(/^__Host-aarv_sid=/);
    const { order } = await body(res);
    expect(order).toMatchObject({
      number: o.number,
      canCancel: true,
      rx: { id: s.rx._id.toHexString() },
    });
    expect(order.timeline.length).toBeGreaterThan(0);
  });

  it("Review Focus 5: another user's, a missing and a malformed number are the same 404", async () => {
    const theirs = await seedOrder({ userId: new ObjectId() });
    const missing = await get("AAR-2611-99999");
    const other = await get(theirs.number);
    const bad = await get("AAR-1");
    for (const res of [missing, other, bad]) {
      expect(res.status).toBe(404);
      expect(await body(res)).toEqual({ error: "not_found" });
    }
  });

  it("answers 401 without a session", async () => {
    expect((await get((await mine()).number, "")).status).toBe(401);
  });
});

describe("POST /api/orders/[number]/cancel", () => {
  it("cancels a placed COD order: reason, by customer, history, audit; the note is never logged", async () => {
    const o = await mine();
    clock.advance(2 * 60_000);
    const res = await cancelAs(o.number, { reason: "change_address", note: NOTE });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(/^__Host-aarv_sid=/);
    expect((await body(res)).order).toMatchObject({ status: "cancelled", canCancel: false });
    const after = await stored(o);
    expect(after.cancel).toEqual({ reason: "change_address", note: NOTE, by: "customer" });
    expect(after.statusHistory.at(-1)).toMatchObject({
      from: "placed",
      to: "cancelled",
      by: "customer",
      reason: "change_address",
    });
    const rows = await (
      await getDb()
    )
      .collection<AuditEntry>(AUDIT)
      .find({ action: "order.status" })
      .toArray();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify([rows, logs.flatMap((l) => l.mock.calls)])).not.toContain(NOTE);
  });

  it.each(["pending_payment", "placed", "on_hold", "confirmed"] as OrderStatus[])(
    "cancels from %s",
    async (status) => {
      const o = await mine({ status });
      expect((await cancelAs(o.number)).status).toBe(200);
      expect((await stored(o)).status).toBe("cancelled");
    },
  );

  it.each(["packed", "shipped", "delivered"] as OrderStatus[])(
    "refuses from %s with 409 not_cancellable, changing nothing",
    async (status) => {
      const o = await mine({ status });
      const res = await cancelAs(o.number);
      expect(res.status).toBe(409);
      expect(await body(res)).toEqual({ error: "not_cancellable" });
      expect(await stored(o)).toEqual(o);
    },
  );

  it("M1: a retry of a cancel already made is 200 with the order and writes nothing more", async () => {
    const o = await mine();
    expect((await cancelAs(o.number)).status).toBe(200);
    const once = await stored(o);
    const again = await cancelAs(o.number, { reason: "other" });
    expect(again.status).toBe(200);
    expect((await body(again)).order).toMatchObject({ number: o.number, status: "cancelled" });
    expect(await stored(o)).toEqual(once);
  });

  it("an order cancelled by staff stays 409 not_cancellable", async () => {
    const o = await mine({
      status: "cancelled",
      cancel: { reason: "other", note: null, by: "staff" },
    });
    expect((await cancelAs(o.number)).status).toBe(409);
  });

  it("two parallel cancels: both 200, one history entry", async () => {
    const o = await mine();
    const res = await Promise.all([cancelAs(o.number), cancelAs(o.number)]);
    expect(res.map((r) => r.status)).toEqual([200, 200]);
    expect((await stored(o)).statusHistory).toHaveLength(1);
  });

  it("a paid prepaid order is refunded in full with receipt rf_<number>", async () => {
    const base = await paidPrepaid();
    const res = await cancelAs(base.number);
    expect(res.status).toBe(200);
    const after = await stored(base);
    expect(after.status).toBe("cancelled");
    expect(after.payment.status).toBe("refunded");
    const refunds = await (
      await getDb()
    )
      .collection(FAKE_GATEWAY_COLLECTION)
      .find({ type: "refund" })
      .toArray();
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({ receipt: `rf_${base.number}` });
  });

  it("rejects bad bodies with 400 and writes nothing: a 501-character note, a reason, an extra field", async () => {
    const o = await mine();
    for (const bad of [
      { reason: "change_address", note: "x".repeat(501) },
      { reason: "payment_not_completed" },
      { note: "no reason" },
      { reason: "other", by: "staff" },
    ]) {
      slide();
      const res = await cancelAs(o.number, bad);
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect(res.headers.get("set-cookie")).toMatch(/^__Host-aarv_sid=/);
    }
    expect(await stored(o)).toEqual(o);
  });

  it("Review Focus 5: another user's order and a malformed number are 404, and nothing changes", async () => {
    const theirs = await seedOrder({ userId: new ObjectId() });
    const res = await cancelAs(theirs.number);
    expect(res.status).toBe(404);
    expect(await body(res)).toEqual({ error: "not_found" });
    expect(await stored(theirs)).toEqual(theirs);
    expect((await cancelAs("AAR-1")).status).toBe(404);
  });

  it("answers 401 without a session and 403 without an Origin", async () => {
    const o = await mine();
    const noOrigin = await cancel(
      jsonReq("POST", "/x", { reason: "other" }, { cookie: s.cookie, origin: null }),
      ctx(o.number),
    );
    expect(noOrigin.status).toBe(403);
    expect((await cancelAs(o.number, { reason: "other" }, "")).status).toBe(401);
    expect((await stored(o)).status).toBe("placed");
  });

  it("M3: logs the refund outcome by order id and code only", async () => {
    const base = await paidPrepaid();
    await cancelAs(base.number, { reason: "other", note: NOTE });
    const out = JSON.stringify(logs.flatMap((l) => l.mock.calls));
    expect(out).toContain(base._id.toHexString());
    expect(out).toMatch(/processed|requested/);
    expect(out).not.toContain(NOTE);
  });

  it("M4: a failed re-read after the commit is still 200, with the committed order", async () => {
    const base = await paidPrepaid();
    const real = (
      await vi.importActual<typeof import("@/server/orders/orders")>("@/server/orders/orders")
    ).findOrderForUser;
    vi.mocked(findOrderForUser)
      .mockImplementationOnce(real)
      .mockRejectedValueOnce(new Error("read failed"));
    const res = await cancelAs(base.number);
    expect(res.status).toBe(200);
    expect((await body(res)).order).toMatchObject({ number: base.number, status: "cancelled" });
    expect((await stored(base)).status).toBe("cancelled");
  });
});
