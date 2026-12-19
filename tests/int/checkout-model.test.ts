import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { addAddress } from "@/server/account/addresses";
import { CARTS_COLLECTION } from "@/server/cart/carts";
import { addToCart } from "@/server/cart/service";
import { CATEGORY_LIST } from "@/server/catalogue/categories";
import { CATEGORIES_COLLECTION, PRODUCTS_COLLECTION } from "@/server/catalogue/collections";
import { DEFAULT_MRP_PAISE, saleUnit } from "@/server/catalogue/pricing";
import { CatalogueJson } from "@/server/catalogue/schema";
import { seedCatalogue, toProductDoc } from "@/server/catalogue/seed";
import { USERS_COLLECTION } from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import "@/server/db/register-all";
import { resetDepsForTests } from "@/server/deps";
import { getCheckout } from "@/server/orders/checkout";
import { ORDERS_COLLECTION } from "@/server/orders/orders";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import type { ImageManifest } from "../../scripts/sync-product-images";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder, seedRx } from "../helpers/orders";
import { signedIn } from "../helpers/session";

const catalogue = CatalogueJson.parse(JSON.parse(readFileSync("data/products.json", "utf8")));
const manifest = JSON.parse(readFileSync("data/product-images.json", "utf8")) as ImageManifest;
const SEEDED = new Date("2026-11-17T00:00:00Z");
const DAY = 86_400_000;
const price = (slug: string) => {
  const { mrpPaise, packLabel } = catalogue.products.find((p) => p.slug === slug)!;
  return saleUnit({ mrpPaise: mrpPaise!, packLabel }).unitPaise;
};
/** Runs once, during the next price read: where a second tab's edit lands in the tests. */
let duringPricing: (() => Promise<void>) | null = null;
vi.mock("@/server/catalogue/queries", async (orig) => {
  const real = await orig<typeof import("@/server/catalogue/queries")>();
  return {
    ...real,
    getPurchasableBySlugs: async (...a: Parameters<typeof real.getPurchasableBySlugs>) => {
      const out = await real.getPurchasableBySlugs(...a);
      const hook = duringPricing;
      duringPricing = null;
      await hook?.();
      return out;
    },
  };
});
let clock: ReturnType<typeof installClock>;

beforeAll(async () => {
  await startMemoryReplSet();
}, 120_000);
afterAll(async () => {
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  clock = installClock("2026-11-29T05:00:00Z");
  await clearCollections(
    PRODUCTS_COLLECTION,
    CATEGORIES_COLLECTION,
    CARTS_COLLECTION,
    USERS_COLLECTION,
    ORDERS_COLLECTION,
    PRESCRIPTIONS_COLLECTION,
  );
  await seedCatalogue(
    await getDb(),
    {
      categories: CATEGORY_LIST,
      products: catalogue.products.map((p) =>
        toProductDoc(p, manifest[p.slug]!, DEFAULT_MRP_PAISE, SEEDED),
      ),
    },
    SEEDED,
  );
});

const check = async (online = true) => {
  const { user } = await signedIn();
  return { user, run: () => getCheckout(user, clock.now(), { onlineEnabled: online }) };
};

describe("getCheckout", () => {
  it("is empty for a user with no cart: rev 0, no Rx need, no addresses", async () => {
    const { run } = await check();
    const v = await run();
    expect(v.cartRev).toBe(0);
    expect(v.cart.lines).toEqual([]);
    expect(v.addresses).toEqual([]);
    expect(v.rx).toEqual({ needed: false, saved: [], past: [] });
  });

  it("returns the server-priced cart, its rev, the addresses and the Rx need", async () => {
    const { user, run } = await check();
    await addToCart(user._id, "sacuwin-100", 2, clock.now());
    await addAddress(
      user._id,
      {
        name: "Asha Rao",
        mobile: "9876543210",
        line1: "1 Test Street",
        line2: "Area",
        pincode: "110092",
        city: "New Delhi",
        state: "Delhi",
        makeDefault: true,
      },
      clock.now(),
    );
    const v = await run();
    expect(v.cartRev).toBe(1);
    expect(v.cart.totals.payablePaise).toBe(price("sacuwin-100") * 2);
    expect(v.addresses).toHaveLength(1);
    expect(v.rx.needed).toBe(true);
  });

  it("marks expired and rejected Rx not usable, a pending one usable", async () => {
    const { user, run } = await check();
    const now = clock.now();
    const ok = await seedRx(user._id, { status: "pending", rxDate: null });
    const rejected = await seedRx(user._id, { status: "rejected" });
    const expired = await seedRx(user._id, {
      rxDate: new Date(now.getTime() - 400 * DAY),
      validUntil: new Date(now.getTime() - DAY),
    });
    const approved = await seedRx(user._id, {});
    const v = await run();
    const by = Object.fromEntries(v.rx.saved.map((r) => [r.id, r]));
    expect(by[ok._id.toHexString()]).toMatchObject({ status: "under_review", usable: true });
    expect(by[rejected._id.toHexString()]).toMatchObject({ status: "rejected", usable: false });
    expect(by[expired._id.toHexString()]).toMatchObject({ status: "expired", usable: false });
    expect(by[approved._id.toHexString()]).toMatchObject({ status: "approved", usable: true });
  });

  it("lists a past order's Rx once even when two orders used it, newest first, at most 5", async () => {
    const { user, run } = await check();
    const now = clock.now();
    const shared = await seedRx(user._id);
    await seedOrder({
      userId: user._id,
      rxId: shared._id,
      createdAt: new Date(now.getTime() - 3 * DAY),
    });
    await seedOrder({
      userId: user._id,
      rxId: shared._id,
      createdAt: new Date(now.getTime() - 2 * DAY),
    });
    const v = await run();
    expect(v.rx.past).toHaveLength(1);
    expect(v.rx.past[0]).toMatchObject({
      itemsLabel: "Sacuwin 100 × 2 (6 strips)",
      orderedAt: new Date(now.getTime() - 2 * DAY).toISOString(),
    });
    expect(v.rx.past[0]!.rx).toMatchObject({ id: shared._id.toHexString(), usable: true });

    for (let i = 0; i < 7; i++) {
      await seedOrder({ userId: user._id, createdAt: new Date(now.getTime() - (10 + i) * DAY) });
    }
    expect((await run()).rx.past).toHaveLength(5);
  });

  it("never shows another user's Rx, order or address", async () => {
    const { user, run } = await check();
    const other = await signedIn();
    const theirRx = await seedRx(other.user._id);
    await seedOrder({ userId: other.user._id, rxId: theirRx._id });
    const v = await run();
    expect(v.rx.saved).toEqual([]);
    expect(v.rx.past).toEqual([]);
    expect(JSON.stringify(v)).not.toContain(theirRx._id.toHexString());
    expect(user._id.equals(other.user._id)).toBe(false);
    // an order of this user pointing at another user's Rx does not leak it either
    await seedOrder({ userId: user._id, rxId: theirRx._id });
    const w = await run();
    expect(w.rx.past).toEqual([]);
    expect(JSON.stringify(w)).not.toContain(theirRx._id.toHexString());
  });

  it("COD is allowed within 5,000 and refused above", async () => {
    const { user, run } = await check();
    await addToCart(user._id, "sacuwin-100", 5, clock.now());
    expect((await run()).payment).toMatchObject({
      codLimitPaise: 500_000,
      cod: { allowed: true, reason: null },
    });
    await addToCart(user._id, "bemptor-r40", 2, clock.now());
    const v = await run();
    expect(v.cart.totals.payablePaise).toBe(price("sacuwin-100") * 5 + price("bemptor-r40") * 2);
    expect(v.payment.cod).toEqual({ allowed: false, reason: "over_limit" });
  });

  it("cartRev is the rev of the cart that was priced, even if the cart changes during pricing", async () => {
    const { user, run } = await check();
    await addToCart(user._id, "sacuwin-100", 1, clock.now()); // rev 1
    duringPricing = async () => {
      await addToCart(user._id, "sacuwin-100", 1, clock.now()); // another tab: rev 2
    };
    const v = await run();
    expect(v.cart.lines.map((l) => l.qty)).toEqual([1]);
    expect(v.cartRev).toBe(1); // the rev of the qty-1 cart, never the newer rev 2
    const w = await run();
    expect(w.cart.lines.map((l) => l.qty)).toEqual([2]);
    expect(w.cartRev).toBe(2);
  });

  it("a retired line is pruned and the rev is the pruned cart's", async () => {
    const { user, run } = await check();
    await addToCart(user._id, "sacuwin-100", 1, clock.now());
    await addToCart(user._id, "hyloage", 1, clock.now()); // rev 2
    await (
      await getDb()
    )
      .collection(PRODUCTS_COLLECTION)
      .updateOne({ slug: "hyloage" }, { $set: { active: false } });
    const v = await run();
    expect(v.cart.lines.map((l) => l.slug)).toEqual(["sacuwin-100"]);
    expect(v.cartRev).toBe(3);
  });

  it("keyId is the gateway's key id when online payments are on, null when off", async () => {
    const on = await check(true);
    const v = await on.run();
    expect(v.keyId).toBe("fake");
    expect(v.payment.onlineEnabled).toBe(true);
    const off = await check(false);
    const w = await off.run();
    expect(w.keyId).toBeNull();
    expect(w.payment.onlineEnabled).toBe(false);
  });
});
