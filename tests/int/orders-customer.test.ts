import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as list } from "@/app/api/orders/route";
import { GET as detail } from "@/app/api/orders/[number]/route";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { CARTS_COLLECTION } from "@/server/cart/carts";
import { CATEGORIES_COLLECTION, PRODUCTS_COLLECTION } from "@/server/catalogue/collections";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import { ORDERS_COLLECTION, type OrderDoc } from "@/server/orders/orders";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import { createFakePayments, FAKE_GATEWAY_COLLECTION } from "@/server/providers/fake-payments";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { jsonReq } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder, seedShopper, type Shopper } from "../helpers/orders";

/** The customer's order list and detail routes (Task O11, part 1). */
const AUDIT = "audit_logs";
let clock: ReturnType<typeof installClock>;
let s: Shopper;

const ctx = (number: string) => ({ params: Promise.resolve({ number }) });
const get = (number: string, cookie: string | undefined = s.cookie) =>
  detail(jsonReq("GET", `/api/orders/${number}`, undefined, { cookie }), ctx(number));
const slide = () => clock.advance(2 * 60_000);
const mine = (o: Partial<OrderDoc> = {}) => seedOrder({ userId: s.user._id, rxId: s.rx._id, ...o });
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
  await clearCollections(
    ...[PRODUCTS_COLLECTION, CATEGORIES_COLLECTION, CARTS_COLLECTION, ORDERS_COLLECTION],
    ...[PRESCRIPTIONS_COLLECTION, USERS_COLLECTION, SESSIONS_COLLECTION, RATE_LIMITS_COLLECTION],
    ...[AUDIT, FAKE_GATEWAY_COLLECTION],
  );
  s = await seedShopper();
});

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
