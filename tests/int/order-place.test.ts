import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
import { placeOrder, type PlaceOrderInput } from "@/server/orders/place";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import { createFakePayments, FAKE_GATEWAY_COLLECTION } from "@/server/providers/fake-payments";
import { GatewayError } from "@/server/providers/types";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { placeInput, seedShopper, type Shopper } from "../helpers/orders";

/**
 * `hooks.beforeNumber` runs as placement takes its number: after every check, before the
 * transaction. A test parks calls there to force a race into the transaction.
 */
const hooks = vi.hoisted(() => ({ beforeNumber: null as null | (() => Promise<void>) }));
vi.mock("@/server/orders/order-number", async (orig) => {
  const real = await orig<typeof import("@/server/orders/order-number")>();
  return {
    ...real,
    nextOrderNumber: async (now: Date) => {
      await hooks.beforeNumber?.();
      return real.nextOrderNumber(now);
    },
  };
});
/** Holds calls at the number step until `n` of them have passed every check. */
function barrier(n: number) {
  let arrived = 0;
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  hooks.beforeNumber = async () => {
    if (++arrived === n) open();
    await gate;
  };
}

/** placeOrder: the replay, the checks, the number, then one transaction. */
const AUDIT = "audit_logs";
let clock: ReturnType<typeof installClock>;
let s: Shopper;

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
  hooks.beforeNumber = null;
  clock = installClock("2026-11-27T06:00:00Z");
  setDepsForTests({ payments: createFakePayments() });
  await clearCollections(
    ...[PRODUCTS_COLLECTION, CATEGORIES_COLLECTION, CARTS_COLLECTION, ORDERS_COLLECTION],
    ...[PRESCRIPTIONS_COLLECTION, USERS_COLLECTION, AUDIT, FAKE_GATEWAY_COLLECTION],
  );
  s = await seedShopper();
});

const input = (o: Partial<PlaceOrderInput> = {}) => placeInput(s, o);
const place = (i: PlaceOrderInput) => placeOrder({ user: s.user, input: i, now: clock.now() });
const stored = async () => (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION).find().toArray();
const orderCount = async () => (await stored()).length;

describe("placeOrder: COD", () => {
  it("places the order priced on the server, clears the cart and audits ids and amounts only", async () => {
    const res = await place(await input());
    expect(res).toMatchObject({ ok: true, replay: false });
    if (!res.ok) return;
    expect(res.order).toMatchObject({
      status: "placed",
      number: expect.stringMatching(/^AAR-2611-\d{5}$/),
      userId: s.user._id,
      cartRev: 1,
      totals: { payablePaise: 77400 },
      lines: [{ slug: "sacuwin-100", qty: 2, mrpPaise: 40700, unitPaise: 38700 }],
      address: { line1: "Flat 404 Zebra Residency", pincode: "110092" },
      rxRequired: true,
      rxId: s.rx._id,
      payment: { method: "cod", status: "pending", gatewayOrderId: null },
      cancel: null,
      statusHistory: [],
      createdAt: clock.now(),
      rev: 0,
    });
    expect(await stored()).toEqual([res.order]);
    expect(await readCart(s.user._id)).toMatchObject({ lines: [], rev: 2 });
    const audit = await (await getDb()).collection(AUDIT).find({ action: "order.place" }).toArray();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actor: { type: "user", userId: s.user._id, role: "customer" },
      target: { type: "order", id: res.order._id.toHexString() },
    });
    expect(audit[0]!.meta).toEqual({ method: "cod", packs: 2, payablePaise: 77400 });
  });

  it("Review Focus 1: the same input again, after the cart was cleared, replays the first order", async () => {
    const i = await input();
    const first = await place(i);
    const again = await place(i);
    expect(again).toMatchObject({ ok: true, replay: true });
    expect(again.ok && first.ok && again.order.number === first.order.number).toBe(true);
    expect(await orderCount()).toBe(1);
  });

  it("Review Focus 1: two parallel calls with one key make one order, both answering its number", async () => {
    const i = await input();
    barrier(2);
    const [a, b] = await Promise.all([place(i), place(i)]);
    if (!a.ok || !b.ok) throw new Error("both must succeed");
    expect(a.order.number).toBe(b.order.number);
    expect([a.replay, b.replay].sort()).toEqual([false, true]);
    expect(await orderCount()).toBe(1);
    expect(await readCart(s.user._id)).toMatchObject({ lines: [], rev: 2 });
  });

  it("two keys racing on one cart: one order, the other cart_changed, the cart cleared once", async () => {
    const [i, j] = [await input(), await input()];
    barrier(2);
    const [a, b] = await Promise.all([place(i), place(j)]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect([a, b].find((r) => !r.ok)).toMatchObject({
      error: "cart_changed",
      cart: { lines: [] },
      cartRev: 2,
    });
    expect(await orderCount()).toBe(1);
    expect(await readCart(s.user._id)).toMatchObject({ lines: [], rev: 2 });
  });

  it("a cart edited after the checks is cart_changed in the transaction: no order, the edit kept", async () => {
    hooks.beforeNumber = async () => {
      hooks.beforeNumber = null;
      await addToCart(s.user._id, "sacuwin-100", 1, clock.now());
    };
    const i = await input();
    const refused = await place(i);
    expect(refused).toMatchObject({
      ok: false,
      error: "cart_changed",
      cart: { lines: [{ slug: "sacuwin-100", qty: 3 }], totals: { payablePaise: 116100 } },
      cartRev: 2,
    });
    expect(await orderCount()).toBe(0);
    expect(await readCart(s.user._id)).toMatchObject({ lines: [{ qty: 3 }], rev: 2 });
    // The client resubmits the cart it was shown, with the 409's rev and payable.
    const retried = await place({ ...i, cartRev: 2, expectedPayablePaise: 116100 });
    expect(retried).toMatchObject({
      ok: true,
      order: { cartRev: 2, totals: { payablePaise: 116100 } },
    });
  });

  it("another user's order under the same key is never replayed: each gets their own order", async () => {
    const i = await input();
    const mine = await place(i);
    const other = await seedShopper();
    const theirs = await placeOrder({
      user: other.user,
      input: await placeInput(other, { idempotencyKey: i.idempotencyKey }),
      now: clock.now(),
    });
    expect(theirs).toMatchObject({ ok: true, replay: false, order: { userId: other.user._id } });
    expect(mine.ok && theirs.ok && mine.order.number !== theirs.order.number).toBe(true);
    expect(await orderCount()).toBe(2);
  });

  it("is atomic: when the audit row fails, no order is kept and the cart is not cleared", async () => {
    const db = await getDb();
    await db.command({ collMod: AUDIT, validator: { action: { $ne: "order.place" } } });
    try {
      await expect(place(await input())).rejects.toThrow();
    } finally {
      await db.command({ collMod: AUDIT, validator: {} });
    }
    expect(await orderCount()).toBe(0);
    expect(await readCart(s.user._id)).toMatchObject({ lines: [{ slug: "sacuwin-100" }], rev: 1 });
  });

  it("a refused check writes nothing", async () => {
    expect(await place(await input({ cartRev: 9 }))).toMatchObject({ error: "cart_changed" });
    expect(await place(await input({ rxId: null }))).toEqual({ ok: false, error: "rx_required" });
    expect(await orderCount()).toBe(0);
    expect(await (await getDb()).collection(AUDIT).countDocuments()).toBe(0);
    expect(await readCart(s.user._id)).toMatchObject({ rev: 1 });
  });
});

describe("placeOrder: prepaid (ONLINE_PAYMENTS_PREVIEW=1)", () => {
  beforeEach(() => {
    process.env.ONLINE_PAYMENTS_PREVIEW = "1";
    resetEnvForTests();
  });

  it("starts at pending_payment, keeps the cart and links the fake's gateway order", async () => {
    const res = await place(await input({ method: "prepaid" }));
    expect(res).toMatchObject({
      ok: true,
      replay: false,
      order: {
        status: "pending_payment",
        payment: { method: "prepaid", status: "pending", gatewayOrderId: /^order_fake_/ },
        rev: 1,
      },
    });
    expect(await stored()).toEqual([res.ok && res.order]);
    expect(await readCart(s.user._id)).toMatchObject({ lines: [{ slug: "sacuwin-100" }], rev: 1 });
  });

  it("writes the cart in its transaction (placing), so a privacy erase's cart delete conflicts with it", async () => {
    const res = await place(await input({ method: "prepaid" }));
    expect(res.ok && res.order._id).toBeTruthy();
    expect(await readCart(s.user._id)).toMatchObject({
      rev: 1,
      placing: { orderId: res.ok && res.order._id, at: clock.now() },
    });
  });

  it("a cart edited after the checks is cart_changed: no order, no placing mark", async () => {
    hooks.beforeNumber = async () => {
      hooks.beforeNumber = null;
      await addToCart(s.user._id, "sacuwin-100", 1, clock.now());
    };
    expect(await place(await input({ method: "prepaid" }))).toMatchObject({
      ok: false,
      error: "cart_changed",
      cartRev: 2,
    });
    expect(await orderCount()).toBe(0);
    expect((await readCart(s.user._id))?.placing).toBeUndefined();
  });

  it("a gateway failure still places the order, with no gateway order yet", async () => {
    vi.spyOn(getDeps().payments, "createOrder").mockRejectedValueOnce(
      new GatewayError("unavailable"),
    );
    const res = await place(await input({ method: "prepaid" }));
    expect(res).toMatchObject({
      ok: true,
      order: { status: "pending_payment", payment: { gatewayOrderId: null }, rev: 0 },
    });
    expect(await orderCount()).toBe(1);
  });

  it("one key racing on a prepaid cart: one order and one gateway order, both calls answer it", async () => {
    const i = await input({ method: "prepaid" });
    barrier(2);
    const [a, b] = await Promise.all([place(i), place(i)]);
    if (!a.ok || !b.ok) throw new Error("both must succeed");
    expect([a.replay, b.replay].sort()).toEqual([false, true]);
    expect(a.order.number).toBe(b.order.number);
    const [order] = await stored();
    expect(await orderCount()).toBe(1);
    expect(order!.payment.gatewayOrderId).toMatch(/^order_fake_/);
    expect(await readCart(s.user._id)).toMatchObject({ rev: 1 });
  });

  it("two keys on one prepaid cart give two pending_payment orders and keep the cart (ruling)", async () => {
    const [i, j] = [await input({ method: "prepaid" }), await input({ method: "prepaid" })];
    barrier(2);
    const [a, b] = await Promise.all([place(i), place(j)]);
    expect(a).toMatchObject({ ok: true, replay: false, order: { status: "pending_payment" } });
    expect(b).toMatchObject({ ok: true, replay: false, order: { status: "pending_payment" } });
    expect(await orderCount()).toBe(2);
    expect(await readCart(s.user._id)).toMatchObject({ lines: [{ slug: "sacuwin-100" }], rev: 1 });
  });
});
