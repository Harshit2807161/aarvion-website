import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { USERS_COLLECTION } from "@/server/auth/users";
import { CARTS_COLLECTION, clearCart, readCart } from "@/server/cart/carts";
import { addToCart } from "@/server/cart/service";
import { CATEGORIES_COLLECTION, PRODUCTS_COLLECTION } from "@/server/catalogue/collections";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import { preparePlacement, type PlaceOrderInput } from "@/server/orders/place";
import { PRESCRIPTIONS_COLLECTION, type RxDoc } from "@/server/prescriptions/prescriptions";
import { isRxValidOn } from "@/server/prescriptions/validity";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import {
  fillCart,
  insertTestProduct,
  placeInput,
  seedAddress,
  seedRx,
  seedShopper,
  type Shopper,
} from "../helpers/orders";
import { signedIn } from "../helpers/session";

/** preparePlacement: the cart, price, address, Rx and method checks, in the ruling's order. */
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
  clock = installClock("2026-11-27T06:00:00Z");
  await clearCollections(
    ...[PRODUCTS_COLLECTION, CATEGORIES_COLLECTION, CARTS_COLLECTION],
    ...[PRESCRIPTIONS_COLLECTION, USERS_COLLECTION],
  );
  s = await seedShopper();
});

const prepare = (input: PlaceOrderInput) =>
  preparePlacement({ user: s.user, input, now: clock.now() });
const input = (o: Partial<PlaceOrderInput> = {}) => placeInput(s, o);
const setProduct = async (slug: string, set: Record<string, unknown>) =>
  (await getDb()).collection(PRODUCTS_COLLECTION).updateOne({ slug }, { $set: set });

describe("preparePlacement", () => {
  it("prices the cart from Mongo and copies the address", async () => {
    const res = await prepare(await input());
    expect(res).toEqual({
      ok: true,
      draft: {
        lines: [expect.objectContaining({ slug: "sacuwin-100", qty: 2, mrpPaise: 122100 })],
        totals: expect.objectContaining({ payablePaise: 170800 }),
        address: {
          name: "Asha Rao",
          mobile: "9876543210",
          line1: "Flat 404 Zebra Residency",
          line2: "Shahdara",
          pincode: "110092",
          city: "New Delhi",
          state: "Delhi",
        },
        rxRequired: true,
        rxId: s.rx._id,
      },
    });
    expect(res.ok && res.draft.lines[0]!.unitPaise).toBe(85400);
  });

  it("an empty cart (none, or cleared) is cart_empty", async () => {
    await clearCart(s.user._id, 1, clock.now());
    expect(await prepare(await input())).toEqual({ ok: false, error: "cart_empty" });
    await clearCollections(CARTS_COLLECTION);
    expect(await prepare(await input())).toEqual({ ok: false, error: "cart_empty" });
  });

  it("refuses COD over the cap (10 x Bemptor R40, 1,365,000) and allows exactly 500,000", async () => {
    await fillCart(s.user._id, [["bemptor-r40", 10]]);
    expect(await prepare(await input())).toEqual({ ok: false, error: "cod_limit" });
    await insertTestProduct("test-cap-pack", { packLabel: "10 ml", mrpPaise: 71500 });
    await fillCart(s.user._id, [["test-cap-pack", 10]]);
    expect(await prepare(await input())).toMatchObject({
      ok: true,
      draft: { totals: { payablePaise: 500_000 } },
    });
  });

  it("refuses prepaid while online payments are off, at any amount; the preview flag allows it", async () => {
    const off = { ok: false, error: "online_payments_disabled" };
    expect(await prepare(await input({ method: "prepaid" }))).toEqual(off);
    await fillCart(s.user._id, [["bemptor-r40", 10]]);
    expect(await prepare(await input({ method: "prepaid" }))).toEqual(off);
    process.env.ONLINE_PAYMENTS_PREVIEW = "1";
    resetEnvForTests();
    expect(await prepare(await input({ method: "prepaid" }))).toMatchObject({ ok: true });
  });
});

describe("Review Focus 4: the cart or a price changed since Review", () => {
  it("a stale cartRev is cart_changed with the fresh cart", async () => {
    const i = await input();
    await addToCart(s.user._id, "sacuwin-100", 1, clock.now());
    expect(await prepare(i)).toMatchObject({
      ok: false,
      error: "cart_changed",
      cart: { lines: [{ qty: 3 }] },
    });
  });

  it("a corrected label is price_changed even when the price is the same", async () => {
    // 3 strips either way, at the same MRP: the customer was shown 42 tablets, not 30.
    const i = await input();
    await setProduct("sacuwin-100", { packLabel: "Strip of 10 tablets" });
    expect(await prepare(i)).toMatchObject({
      ok: false,
      error: "price_changed",
      cart: {
        lines: [{ packLabel: "Strip of 10 tablets" }],
        totals: { payablePaise: i.expectedPayablePaise },
      },
    });
    expect(await prepare(await input())).toMatchObject({ ok: true });
  });

  it("an MRP edited by staff is price_changed with the repriced cart", async () => {
    const i = await input();
    await setProduct("sacuwin-100", { mrpPaise: 41700 });
    expect(await prepare(i)).toMatchObject({
      ok: false,
      error: "price_changed",
      cart: { totals: { payablePaise: 175000 } },
    });
  });

  it("a retired product, or a line over a cap, is cart_changed", async () => {
    const i = await input();
    await setProduct("sacuwin-100", { active: false });
    expect(await prepare(i)).toMatchObject({
      ok: false,
      error: "cart_changed",
      cart: { lines: [] },
    });
    await setProduct("sacuwin-100", { active: true });
    await (
      await getDb()
    )
      .collection(CARTS_COLLECTION)
      .updateOne({ _id: s.user._id }, { $set: { lines: [{ slug: "sacuwin-100", qty: 11 }] } });
    expect(await prepare(await input())).toMatchObject({ ok: false, error: "cart_changed" });
    expect((await readCart(s.user._id))!.lines).toEqual([{ slug: "sacuwin-100", qty: 11 }]);
  });
});

describe("a 409 carries the fresh cart's rev, so a resubmit with it is accepted", () => {
  /** The input a client sends after showing the 409's cart again. */
  async function resubmit(i: PlaceOrderInput) {
    const refused = await prepare(i);
    if (refused.ok || !refused.cart) throw new Error("expected a 409 with a cart");
    expect(refused.cartRev).toBe((await readCart(s.user._id))!.rev);
    const next = {
      ...i,
      cartRev: refused.cartRev!,
      expectedPayablePaise: refused.cart.totals.payablePaise,
      expectedPacks: refused.cart.lines.map((l) => l.packLabel),
    };
    return { refused, retried: await prepare(next) };
  }

  it("after a stale cartRev", async () => {
    const i = await input();
    await addToCart(s.user._id, "sacuwin-100", 1, clock.now());
    const { refused, retried } = await resubmit(i);
    expect(refused).toMatchObject({ error: "cart_changed", cartRev: 2 });
    expect(retried).toMatchObject({ ok: true, draft: { totals: { payablePaise: 256200 } } });
  });

  it("after an MRP change", async () => {
    const i = await input();
    await setProduct("sacuwin-100", { mrpPaise: 41700 });
    const { refused, retried } = await resubmit(i);
    expect(refused).toMatchObject({ error: "price_changed", cartRev: 1 });
    expect(retried).toMatchObject({ ok: true, draft: { totals: { payablePaise: 175000 } } });
  });

  it("after a retired product was pruned from the cart by the 409 itself", async () => {
    await addToCart(s.user._id, "caftop", 1, clock.now());
    const i = await input();
    await setProduct("caftop", { active: false });
    const { refused, retried } = await resubmit(i);
    // The prune wrote the cart (rev 2 -> 3); the 409 carries the rev after that write.
    expect(refused).toMatchObject({
      error: "cart_changed",
      cartRev: 3,
      cart: { lines: [{ slug: "sacuwin-100" }], removed: ["caftop"] },
    });
    expect(retried).toMatchObject({ ok: true, draft: { totals: { payablePaise: 170800 } } });
  });
});

describe("a prescription nobody reviewed", () => {
  it.each(["cod", "prepaid"] as const)(
    "cannot be used 180 days after upload (%s)",
    async (method) => {
      process.env.ONLINE_PAYMENTS_PREVIEW = "1";
      resetEnvForTests();
      const at = (ms: number) => new Date(clock.now().getTime() - 180 * 86_400_000 + ms);
      const pending = (createdAt: Date) =>
        seedRx(s.user._id, { status: "pending", rxDate: null, createdAt });
      const [stale, fresh] = [await pending(at(0)), await pending(at(1))];
      const use = async (rx: RxDoc) => prepare(await input({ method, rxId: rx._id.toHexString() }));
      expect(await use(stale)).toEqual({ ok: false, error: "rx_expired" });
      expect(await use(fresh)).toMatchObject({ ok: true });
    },
  );
});

describe("Review Focus 5: someone else's or an unusable address or prescription", () => {
  it("another user's address is address_not_found", async () => {
    const other = (await signedIn()).user;
    expect(await prepare(await input({ addressId: await seedAddress(other._id) }))).toEqual({
      ok: false,
      error: "address_not_found",
    });
  });

  it("refuses a missing, foreign, rejected or expired Rx, and takes a pending one", async () => {
    const foreign = await seedRx((await signedIn()).user._id);
    const rejected = await seedRx(s.user._id, { status: "rejected" });
    // Approved, and its 6 months ended an hour before the clock.
    const expired = await seedRx(s.user._id, { rxDate: new Date("2026-05-27T05:00:00Z") });
    expect(isRxValidOn(expired, new Date("2026-11-27T04:00:00Z"))).toBe(true);
    const pending = await seedRx(s.user._id, { status: "pending", rxDate: null });
    const hex = (d: RxDoc) => d._id.toHexString();
    expect(await prepare(await input({ rxId: null }))).toEqual({
      ok: false,
      error: "rx_required",
    });
    for (const [rxId, error] of [
      [hex(foreign), "rx_not_found"],
      [new ObjectId().toHexString(), "rx_not_found"],
      [hex(rejected), "rx_rejected"],
      [hex(expired), "rx_expired"],
    ] as const) {
      expect(await prepare(await input({ rxId }))).toEqual({ ok: false, error });
    }
    expect(await prepare(await input({ rxId: hex(pending) }))).toMatchObject({
      ok: true,
      draft: { rxId: pending._id },
    });
  });

  it("ignores and does not keep an rxId on an order with no Rx line", async () => {
    await insertTestProduct("test-otc-pack", { rxRequired: false });
    await fillCart(s.user._id, [["test-otc-pack", 1]]);
    expect(await prepare(await input({ rxId: new ObjectId().toHexString() }))).toMatchObject({
      ok: true,
      draft: { rxRequired: false, rxId: null },
    });
  });

  it("checks in the ruling's order: cart, price, address, Rx, method", async () => {
    const foreignAddress = await seedAddress((await signedIn()).user._id);
    const bad = { addressId: foreignAddress, rxId: null, method: "prepaid" } as const;
    expect(await prepare(await input({ ...bad, cartRev: 9 }))).toMatchObject({
      error: "cart_changed",
    });
    expect(await prepare(await input({ ...bad, expectedPayablePaise: 1 }))).toMatchObject({
      error: "price_changed",
    });
    expect(await prepare(await input(bad))).toEqual({ ok: false, error: "address_not_found" });
    expect(await prepare(await input({ ...bad, addressId: s.addressId }))).toEqual({
      ok: false,
      error: "rx_required",
    });
  });
});
