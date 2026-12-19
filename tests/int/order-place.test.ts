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
import { capturePayment } from "@/server/orders/payment";
import { placeOrder, type PlaceOrderInput } from "@/server/orders/place";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import {
  createFakePayments,
  FAKE_GATEWAY_COLLECTION,
  simulateFakePayment,
} from "@/server/providers/fake-payments";
import { GatewayError } from "@/server/providers/types";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { placeInput, seedOrder, seedRx, seedShopper, type Shopper } from "../helpers/orders";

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
      totals: { payablePaise: 170800 },
      lines: [
        { slug: "sacuwin-100", qty: 2, stripsPerPack: 3, mrpPaise: 122100, unitPaise: 85400 },
      ],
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
    expect(audit[0]!.meta).toEqual({ method: "cod", packs: 2, payablePaise: 170800 });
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
      cart: { lines: [{ slug: "sacuwin-100", qty: 3 }], totals: { payablePaise: 256200 } },
      cartRev: 2,
    });
    expect(await orderCount()).toBe(0);
    expect(await readCart(s.user._id)).toMatchObject({ lines: [{ qty: 3 }], rev: 2 });
    // The client resubmits the cart it was shown, with the 409's rev and payable.
    const retried = await place({ ...i, cartRev: 2, expectedPayablePaise: 256200 });
    expect(retried).toMatchObject({
      ok: true,
      order: { cartRev: 2, totals: { payablePaise: 256200 } },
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

  it("two keys racing on one prepaid cart: the later commit supersedes the earlier unpaid order", async () => {
    const [i, j] = [await input({ method: "prepaid" }), await input({ method: "prepaid" })];
    barrier(2);
    const [a, b] = await Promise.all([place(i), place(j)]);
    expect(a).toMatchObject({ ok: true, replay: false });
    expect(b).toMatchObject({ ok: true, replay: false });
    const all = await stored();
    expect(all).toHaveLength(2);
    expect(all.filter((o) => o.status === "pending_payment")).toHaveLength(1);
    expect(all.filter((o) => o.cancel?.reason === "superseded")).toHaveLength(1);
    expect(await readCart(s.user._id)).toMatchObject({ lines: [{ slug: "sacuwin-100" }], rev: 1 });
  });
});

describe("placeOrder: at most one unpaid order per cart revision (I1)", () => {
  beforeEach(() => {
    process.env.ONLINE_PAYMENTS_PREVIEW = "1";
    resetEnvForTests();
  });
  const first = async () => {
    const res = await place(await input({ method: "prepaid" }));
    if (!res.ok) throw new Error("first placement must succeed");
    return res.order;
  };
  const reread = async (o: OrderDoc) =>
    (await stored()).find((x) => x._id.equals(o._id)) as OrderDoc;

  it("prepaid, dismiss, then COD: one live order, the first cancelled `superseded` by the system", async () => {
    const a = await first();
    const res = await place(await input({ method: "cod" }));
    expect(res).toMatchObject({ ok: true, replay: false, order: { status: "placed" } });
    const old = await reread(a);
    expect(old).toMatchObject({
      status: "cancelled",
      cancel: { reason: "superseded", note: null, by: "system" },
      payment: { status: "pending", paymentId: null },
    });
    expect(old.statusHistory.map((h) => h.to)).toEqual(["cancelled"]);
    const audit = await (
      await getDb()
    )
      .collection(AUDIT)
      .find({ action: "order.status", "target.id": a._id.toHexString() })
      .toArray();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actor: { type: "system" },
      meta: { from: "pending_payment", to: "cancelled", by: "system" },
    });
    const live = (await stored()).filter((o) => o.status !== "cancelled");
    expect(live).toHaveLength(1);
    // No customer message for an unpaid cancel.
    expect(
      await (await getDb()).collection("notifications").countDocuments({ orderId: a._id }),
    ).toBe(0);
  });

  it("prepaid, change the address, prepaid again: the first is superseded", async () => {
    const a = await first();
    const res = await place(await input({ method: "prepaid" }));
    expect(res).toMatchObject({ ok: true, order: { status: "pending_payment" } });
    expect((await reread(a)).cancel?.reason).toBe("superseded");
  });

  it("superseding an order whose prescription was rejected tells the customer that, once", async () => {
    const a = await first();
    const rxs = (await getDb()).collection(PRESCRIPTIONS_COLLECTION);
    await rxs.updateOne({ _id: a.rxId! }, { $set: { status: "rejected" } });
    const fresh = await seedRx(s.user._id); // ordering again with a new prescription
    const res = await place(await input({ method: "prepaid", rxId: fresh._id.toHexString() }));
    expect(res).toMatchObject({ ok: true, order: { status: "pending_payment" } });
    expect((await reread(a)).cancel).toEqual({
      reason: "prescription_rejected",
      note: null,
      by: "system",
    });
    const sent = await (
      await getDb()
    )
      .collection("notifications")
      .find({ orderId: a._id })
      .toArray();
    expect(sent.map((n) => `${n.type}:${n.channel}`)).toEqual(["rx_rejected:sms"]);
  });

  it("a late capture on the superseded order is refunded, not kept", async () => {
    const a = await first();
    await place(await input({ method: "cod" }));
    const { paymentId } = await simulateFakePayment({
      gatewayOrderId: a.payment.gatewayOrderId!,
      outcome: "captured",
    });
    const refund = vi.spyOn(getDeps().payments, "refund");
    const outcome = await capturePayment({
      order: a,
      paymentId,
      source: "webhook",
      now: clock.now(),
    });
    expect(outcome).toBe("refunding");
    expect(refund).toHaveBeenCalledTimes(1);
    expect(refund).toHaveBeenCalledWith(
      expect.objectContaining({ paymentId, amountPaise: a.totals.payablePaise }),
    );
    expect(await reread(a)).toMatchObject({
      status: "cancelled",
      payment: { paymentId, refund: { requestedAt: expect.any(Date) } },
    });
  });

  it("a capture that committed before the new placement: the cart is gone (cart_empty), no new order", async () => {
    const a = await first();
    const stale = await input({ method: "cod" });
    const { paymentId } = await simulateFakePayment({
      gatewayOrderId: a.payment.gatewayOrderId!,
      outcome: "captured",
    });
    expect(await capturePayment({ order: a, paymentId, source: "webhook", now: clock.now() })).toBe(
      "placed",
    );
    expect(await place(stale)).toMatchObject({ ok: false, error: "cart_empty" });
    expect(await orderCount()).toBe(1);
    expect((await reread(a)).status).toBe("placed");
  });

  it("a capture committing between the checks and the transaction aborts the placement", async () => {
    const a = await first();
    const stale = await input({ method: "cod" });
    hooks.beforeNumber = async () => {
      hooks.beforeNumber = null;
      const { paymentId } = await simulateFakePayment({
        gatewayOrderId: a.payment.gatewayOrderId!,
        outcome: "captured",
      });
      await capturePayment({ order: a, paymentId, source: "webhook", now: clock.now() });
    };
    expect(await place(stale)).toMatchObject({ ok: false, error: "cart_changed" });
    expect(await orderCount()).toBe(1);
    expect((await reread(a)).status).toBe("placed");
  });

  const blockChecks = async (o: OrderDoc) =>
    (await getDb())
      .collection<OrderDoc>(ORDERS_COLLECTION)
      .updateOne({ _id: o._id }, { $set: { "payment.checkBlocked": true } });

  it("an earlier order whose payment checks are blocked is asked about first: none captured, it is superseded", async () => {
    const a = await first();
    await blockChecks(a);
    const res = await place(await input({ method: "cod" }));
    expect(res).toMatchObject({ ok: true, order: { status: "placed" } });
    expect((await reread(a)).cancel?.reason).toBe("superseded");
  });

  it("a captured payment on a blocked earlier order is applied, not cancelled: that order is placed and paid", async () => {
    const a = await first();
    await blockChecks(a);
    const stale = await input({ method: "cod" });
    const { paymentId } = await simulateFakePayment({
      gatewayOrderId: a.payment.gatewayOrderId!,
      outcome: "captured",
    });
    // The paid order took the cart: the shopper is told it went through, with its number.
    expect(await place(stale)).toEqual({
      ok: false,
      error: "earlier_order_paid",
      orderNumber: a.number,
    });
    expect(await orderCount()).toBe(1);
    expect(await reread(a)).toMatchObject({
      status: "placed",
      cancel: null,
      payment: { status: "paid", paymentId, checkBlocked: false },
    });
  });

  it("a captured payment of another amount on a blocked earlier order is a mismatch: that order is left, the new one places", async () => {
    const a = await first();
    await blockChecks(a);
    await simulateFakePayment({
      gatewayOrderId: a.payment.gatewayOrderId!,
      outcome: "captured",
      amountPaise: 100,
    });
    const res = await place(await input({ method: "cod" }));
    expect(res).toMatchObject({ ok: true, order: { status: "placed" } });
    expect(await reread(a)).toMatchObject({ status: "pending_payment", cancel: null });
    const mismatch = await (
      await getDb()
    )
      .collection(AUDIT)
      .findOne({ action: "payment.mismatch", "target.id": a._id.toHexString() });
    expect(mismatch?.meta).toMatchObject({ reason: "amount", source: "placement" });
  });

  it("when the gateway cannot answer, the blocked earlier order is left for the sweep and staff; the new order still places", async () => {
    const a = await first();
    await blockChecks(a);
    const fake = createFakePayments();
    setDepsForTests({
      payments: {
        ...fake,
        fetchOrderPayments: async () => {
          throw new GatewayError("unavailable");
        },
      },
    });
    const res = await place(await input({ method: "cod" }));
    expect(res).toMatchObject({ ok: true, order: { status: "placed" } });
    expect(await reread(a)).toMatchObject({ status: "pending_payment", cancel: null });
  });

  it("a different cart revision leaves the earlier unpaid order alone", async () => {
    const a = await first();
    await addToCart(s.user._id, "sacuwin-100", 1, clock.now());
    const res = await place(await input({ method: "prepaid" }));
    expect(res).toMatchObject({ ok: true, order: { cartRev: 2 } });
    expect((await reread(a)).status).toBe("pending_payment");
  });

  it("another user's unpaid order is never touched", async () => {
    const other = await seedOrder({ status: "pending_payment", cartRev: 1 });
    await first();
    await place(await input({ method: "cod" }));
    expect((await reread(other)).status).toBe("pending_payment");
  });

  it("replays stay idempotent: the superseded order's key answers it, nothing is cancelled twice", async () => {
    const i = await input({ method: "prepaid" });
    const a = await place(i);
    await place(await input({ method: "cod" }));
    const again = await place(i);
    expect(again).toMatchObject({ ok: true, replay: true });
    const old = await reread(a.ok ? a.order : (null as never));
    expect(old.statusHistory).toHaveLength(1);
    expect(old.rev).toBeGreaterThan(0);
    expect(await orderCount()).toBe(2);
  });
});
