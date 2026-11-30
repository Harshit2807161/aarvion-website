import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/orders/route";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { CARTS_COLLECTION, readCart } from "@/server/cart/carts";
import { addToCart } from "@/server/cart/service";
import { CATEGORIES_COLLECTION, PRODUCTS_COLLECTION } from "@/server/catalogue/collections";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { getDeps, resetDepsForTests, setDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import { ORDERS_COLLECTION, type OrderDoc } from "@/server/orders/orders";
import type { PlaceOrderInput } from "@/server/orders/place";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import { createFakePayments, FAKE_GATEWAY_COLLECTION } from "@/server/providers/fake-payments";
import { GatewayError } from "@/server/providers/types";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { jsonReq } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { placeInput, seedShopper, type Shopper } from "../helpers/orders";

/** `GET /api/checkout` and `POST /api/orders`: the thin handlers over `getCheckout` and `placeOrder`. */
const AUDIT = "audit_logs";
let clock: ReturnType<typeof installClock>;
let s: Shopper;
let cookie: string;
let logs: ReturnType<typeof vi.spyOn>[];

const input = (o: Partial<PlaceOrderInput> = {}) => placeInput(s, o);
const post = (b: unknown, opts: { cookie?: string | null; origin?: string | null } = {}) =>
  POST(
    jsonReq("POST", "/api/orders", b, {
      cookie: opts.cookie === null ? undefined : (opts.cookie ?? cookie),
      ...(opts.origin === undefined ? {} : { origin: opts.origin }),
    }),
  );
const orderCount = async () => (await getDb()).collection(ORDERS_COLLECTION).countDocuments();
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reads arbitrary response JSON
const body = async (res: Response) => (await res.json()) as Record<string, any>;

beforeAll(async () => {
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  delete process.env.ONLINE_PAYMENTS_PREVIEW;
  resetEnvForTests();
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  delete process.env.ONLINE_PAYMENTS_PREVIEW;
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
  cookie = s.cookie;
});

describe("POST /api/orders: auth, origin and validation", () => {
  it("answers 401 without a session, and 403 bad_origin without an Origin", async () => {
    expect((await post(await input(), { cookie: null })).status).toBe(401);
    const res = await post(await input(), { origin: null });
    expect(res.status).toBe(403);
    expect(await body(res)).toEqual({ error: "bad_origin" });
    expect(await orderCount()).toBe(0);
  });

  it("answers 415 for a non-JSON body and 400 for an unknown method, a bad key or an extra field", async () => {
    const wrong = jsonReq("POST", "/api/orders", "x=1", { cookie, contentType: "text/plain" });
    expect((await POST(wrong)).status).toBe(415);
    for (const bad of [
      { method: "upi" },
      { idempotencyKey: "not-a-uuid" },
      { cartRev: 0 },
      { amountPaise: 1 },
    ]) {
      const res = await post({ ...(await input()), ...bad });
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect(await body(res)).toEqual({ error: "invalid_request" });
    }
    expect(await post("{not json")).toMatchObject({ status: 400 });
    expect(await orderCount()).toBe(0);
  });

  it("carries the sliding cookie on errors too", async () => {
    clock.advance(2 * 60_000);
    const res = await post({ method: "upi" });
    expect(res.status).toBe(400);
    expect(res.headers.get("set-cookie")).toMatch(/^__Host-aarv_sid=/);
  });
});

describe("POST /api/orders: cash on delivery", () => {
  it("places the order: 201, its number, no payment handoff, the cart cleared, the cookie slid", async () => {
    clock.advance(2 * 60_000);
    const res = await post(await input());
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("set-cookie")).toMatch(/^__Host-aarv_sid=/);
    const out = await body(res);
    expect(out.payment).toBeNull();
    expect(out.order).toMatchObject({
      number: expect.stringMatching(/^AAR-2611-\d{5}$/),
      status: "placed",
      payment: { method: "cod", status: "pending" },
      totals: { payablePaise: 77400 },
      rx: { id: s.rx._id.toHexString() },
      canPay: false,
    });
    expect(await orderCount()).toBe(1);
    expect(await readCart(s.user._id)).toMatchObject({ lines: [] });
  });

  it("Review Focus 1: the same body again is 200 with the same number", async () => {
    const i = await input();
    const first = await body(await post(i));
    const again = await post(i);
    expect(again.status).toBe(200);
    expect((await body(again)).order.number).toBe(first.order.number);
    expect(await orderCount()).toBe(1);
  });

  it("Review Focus 1: two parallel posts with one key make one order, both answering its number", async () => {
    const i = await input();
    const [a, b] = await Promise.all([post(i), post(i)]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect((await body(a)).order.number).toBe((await body(b)).order.number);
    expect(await orderCount()).toBe(1);
  });

  it("a stale cartRev is 409 cart_changed with the fresh cart and its rev", async () => {
    const i = await input();
    await addToCart(s.user._id, "sacuwin-100", 1, clock.now());
    const res = await post(i);
    expect(res.status).toBe(409);
    expect(await body(res)).toMatchObject({
      error: "cart_changed",
      cart: { lines: [{ slug: "sacuwin-100", qty: 3 }] },
      cartRev: 2,
    });
    expect(await orderCount()).toBe(0);
  });

  it("a wrong expected payable is 409 price_changed with the fresh cart and its rev", async () => {
    const res = await post(await input({ expectedPayablePaise: 1 }));
    expect(res.status).toBe(409);
    expect(await body(res)).toMatchObject({
      error: "price_changed",
      cart: { totals: { payablePaise: 77400 } },
      cartRev: 1,
    });
  });

  it("maps the other refusals to 409 with the error code and no cart", async () => {
    const other = await post(await input({ addressId: "0".repeat(24) }));
    expect(other.status).toBe(409);
    expect(await body(other)).toEqual({ error: "address_not_found" });
    const norx = await post(await input({ rxId: null }));
    expect(await body(norx)).toEqual({ error: "rx_required" });
    const online = await post(await input({ method: "prepaid" }));
    expect(online.status).toBe(409);
    expect(await body(online)).toEqual({ error: "online_payments_disabled" });
    expect(await orderCount()).toBe(0);
  });

  it("another user's idempotency key is their own order, never the first user's", async () => {
    const i = await input();
    const mine = await body(await post(i));
    const other = await seedShopper();
    const res = await post(await placeInput(other, { idempotencyKey: i.idempotencyKey }), {
      cookie: other.cookie,
    });
    expect(res.status).toBe(201);
    const theirs = await body(res);
    expect(theirs.order.number).not.toBe(mine.order.number);
    expect(await orderCount()).toBe(2);
  });

  it("carries the sliding cookie on a 409 too", async () => {
    clock.advance(2 * 60_000);
    const res = await post(await input({ expectedPayablePaise: 1 }));
    expect(res.status).toBe(409);
    expect(res.headers.get("set-cookie")).toMatch(/^__Host-aarv_sid=/);
  });

  it("limits placements to 20 an hour per user: the 21st is 429 with Retry-After", async () => {
    const bad = { method: "upi" };
    for (let n = 0; n < 20; n++) expect((await post(bad)).status).toBe(400);
    clock.advance(10 * 60_000);
    const res = await post(bad);
    expect(res.status).toBe(429);
    expect(res.headers.get("set-cookie")).toMatch(/^__Host-aarv_sid=/);
    expect(res.headers.get("retry-after")).toBe(String(50 * 60));
    expect(await body(res)).toEqual({ error: "rate_limited", retryAfterSec: 50 * 60 });
    const other = await seedShopper();
    expect((await post(await placeInput(other), { cookie: other.cookie })).status).toBe(201);
    clock.advance(51 * 60_000);
    expect((await post(bad)).status).toBe(400);
  });

  it("logs no address, patient name or phone", async () => {
    await post(await input());
    await post(await input({ expectedPayablePaise: 1 }));
    await post("{broken");
    const logged = JSON.stringify(logs.flatMap((l) => l.mock.calls));
    for (const secret of ["Zebra", "Shahdara", "Asha Rao", "Test Patient", "9876543210"]) {
      expect(logged).not.toContain(secret);
    }
  });
});

describe("POST /api/orders: prepaid (ONLINE_PAYMENTS_PREVIEW=1)", () => {
  const stored = async () =>
    (await (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION).find().toArray())[0]!;
  beforeEach(() => {
    process.env.ONLINE_PAYMENTS_PREVIEW = "1";
    resetEnvForTests();
  });

  it("201 with the gateway handoff, for exactly the payable, and the cart kept", async () => {
    const res = await post(await input({ method: "prepaid" }));
    expect(res.status).toBe(201);
    const out = await body(res);
    expect(out.order).toMatchObject({
      status: "pending_payment",
      payment: { method: "prepaid", status: "pending" },
      canPay: true,
    });
    expect(out.payment).toEqual({
      gatewayOrderId: (await stored()).payment.gatewayOrderId,
      amountPaise: out.order.totals.payablePaise,
      keyId: "fake",
      number: out.order.number,
    });
    expect(out.payment.gatewayOrderId).toMatch(/^order_fake_/);
    expect(await readCart(s.user._id)).toMatchObject({ lines: [{ slug: "sacuwin-100" }], rev: 1 });
  });

  it("a replay is 200 with the same handoff and makes no second gateway order", async () => {
    const i = await input({ method: "prepaid" });
    const first = await body(await post(i));
    const create = vi.spyOn(getDeps().payments, "createOrder");
    const again = await post(i);
    expect(again.status).toBe(200);
    expect((await body(again)).payment).toEqual(first.payment);
    expect(create).not.toHaveBeenCalled();
  });

  it("a new order whose gateway attempt failed is 503 after exactly one createOrder, with the cookie", async () => {
    const create = vi
      .spyOn(getDeps().payments, "createOrder")
      .mockRejectedValueOnce(new GatewayError("unavailable"));
    clock.advance(2 * 60_000);
    const failed = await post(await input({ method: "prepaid" }));
    expect(failed.status).toBe(503);
    expect(failed.headers.get("retry-after")).toBe("5");
    expect(failed.headers.get("set-cookie")).toMatch(/^__Host-aarv_sid=/);
    expect(await body(failed)).toEqual({ error: "gateway_unavailable", retryAfterSec: 5 });
    expect(create).toHaveBeenCalledTimes(1);
    expect((await stored()).payment.gatewayOrderId).toBeNull();
    expect(await orderCount()).toBe(1);
  });

  it("a replay whose order has no gateway order creates one from a fresh read", async () => {
    const i = await input({ method: "prepaid" });
    const create = vi
      .spyOn(getDeps().payments, "createOrder")
      .mockRejectedValueOnce(new GatewayError("unavailable"));
    expect((await post(i)).status).toBe(503);
    create.mockClear();
    const again = await post(i);
    expect(again.status).toBe(200);
    const out = await body(again);
    expect(out.payment).toMatchObject({ keyId: "fake", number: out.order.number });
    expect((await stored()).payment.gatewayOrderId).toBe(out.payment.gatewayOrderId);
    expect(create).toHaveBeenCalledTimes(1);
    expect(await orderCount()).toBe(1);
  });

  it("two parallel posts with one key: one order, one linked gateway order, one handoff", async () => {
    const i = await input({ method: "prepaid" });
    const [a, b] = await Promise.all([post(i), post(i)]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    const [x, y] = [await body(a), await body(b)];
    expect(x.order.number).toBe(y.order.number);
    expect(x.payment).toEqual(y.payment);
    expect(await orderCount()).toBe(1);
    expect((await stored()).payment.gatewayOrderId).toBe(x.payment.gatewayOrderId);
  });

  it("a replay of an order that was paid since has no handoff", async () => {
    const i = await input({ method: "prepaid" });
    await post(i);
    await (
      await getDb()
    )
      .collection(ORDERS_COLLECTION)
      .updateOne({}, { $set: { status: "placed", "payment.status": "paid" } });
    const again = await post(i);
    expect(again.status).toBe(200);
    expect(await body(again)).toMatchObject({ payment: null, order: { status: "placed" } });
  });
});
