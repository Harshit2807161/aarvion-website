import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildStaffOrderView } from "@/server/admin/orders";
import { getProductBySlug } from "@/server/catalogue/queries";
import { PRODUCTS_COLLECTION } from "@/server/catalogue/collections";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import { getCheckout } from "@/server/orders/checkout";
import { cancelOrderByCustomer } from "@/server/orders/customer";
import { findOrderForUser } from "@/server/orders/orders";
import { capturePayment } from "@/server/orders/payment";
import { placeOrder } from "@/server/orders/place";
import { pickText } from "@/server/orders/rules";
import { toOrderView } from "@/server/orders/view";
import { getCart } from "@/server/cart/service";
import {
  createFakePayments,
  readFakeOrderAmount,
  simulateFakePayment,
} from "@/server/providers/fake-payments";
import { installClock } from "../helpers/clock";
import { startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { fillCart, placeInput, seedOrder, seedShopper, type Shopper } from "../helpers/orders";

/**
 * One pack from the product page to the refund: the customer is charged for exactly what the page
 * offered, staff pack that many strips, and an order placed before packs is left as it was.
 */
let clock: ReturnType<typeof installClock>;
let s: Shopper;
let refunded: number[];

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
  await (await getDb()).dropDatabase();
  await ensureIndexes(await getDb());
  clock = installClock("2026-12-20T05:00:00Z");
  process.env.ONLINE_PAYMENTS_PREVIEW = "1";
  resetEnvForTests();
  refunded = [];
  const fake = createFakePayments();
  setDepsForTests({
    payments: {
      ...fake,
      refund: (i) => {
        refunded.push(i.amountPaise);
        return fake.refund(i);
      },
    },
  });
  s = await seedShopper();
});

describe("a pack of strips, from the product page to the refund", () => {
  it("is one price, for one number of strips, everywhere", async () => {
    // 2 packs of Bemptor-R40: 3 strips of 10 at MRP Rs 650, so Rs 1,950 and Rs 1,365 a pack.
    const product = (await getProductBySlug("bemptor-r40"))!;
    expect(product.pricePaise).toBe(136_500);
    await fillCart(s.user._id, [["bemptor-r40", 2]]);
    const { totals } = await getCart(s.user._id, clock.now());
    expect(totals).toMatchObject({ packs: 2, mrpPaise: 390_000, payablePaise: 273_000 });

    const res = await placeOrder({
      user: s.user,
      input: await placeInput(s, { method: "prepaid", expectedPayablePaise: 245_700 }),
      now: clock.now(),
    });
    if (!res.ok) throw new Error(res.error);
    const { order } = res;
    const line = order.lines[0]!;
    expect(line).toMatchObject({
      stripsPerPack: 3,
      mrpPaise: 195_000,
      unitPaise: product.pricePaise,
      qty: 2,
    });

    const gatewayOrderId = order.payment.gatewayOrderId!;
    // Rs 2,730 in cash, 10% less online: the discount is stored and is the whole difference.
    expect(order.totals).toEqual({
      ...totals,
      prepaidDiscountPaise: 27_300,
      payablePaise: 245_700,
    });
    expect(await readFakeOrderAmount(gatewayOrderId)).toBe(245_700);
    const { paymentId } = await simulateFakePayment({ gatewayOrderId, outcome: "captured" });
    const now = clock.now();
    expect(await capturePayment({ order, paymentId, source: "checkout", now })).toBe("placed");

    // Staff see 6 strips: the 60 tablets the customer paid for.
    const staff = await buildStaffOrderView(order, now);
    expect(staff.itemsLabel).toBe("Bemptor-R40 × 2 (6 strips)");
    expect(staff.lines.map(pickText)).toEqual(["6 strips (60 tablets)"]);

    // A new MRP and a new strip size change neither the order nor the money that goes back.
    await (
      await getDb()
    )
      .collection(PRODUCTS_COLLECTION)
      .updateOne(
        { slug: "bemptor-r40" },
        { $set: { mrpPaise: 90_000, packLabel: "Strip of 15 tablets" } },
      );
    const cancelled = await cancelOrderByCustomer({
      user: s.user,
      number: order.number,
      body: { reason: "change_items" },
      now,
    });
    expect(cancelled.ok).toBe(true);
    expect(refunded).toEqual([245_700]);
    const after = (await findOrderForUser(order.number, s.user._id))!;
    expect(after.lines).toEqual(order.lines);
    expect(after.totals).toEqual(order.totals);
  });

  it("reads an order placed before packs as single strips at the price paid", async () => {
    const base = await seedOrder({ userId: s.user._id, rxId: s.rx._id });
    const line = { ...base.lines[0]! };
    delete line.stripsPerPack;
    const old = await seedOrder({
      userId: s.user._id,
      rxId: s.rx._id,
      lines: [{ ...line, mrpPaise: 40_700, unitPaise: 38_700, qty: 2 }],
      totals: {
        packs: 2,
        mrpPaise: 81_400,
        discountPaise: 4_000,
        discountPerPackPaise: 2_000,
        deliveryPaise: 0,
        payablePaise: 77_400,
      },
    });
    const stored = (await findOrderForUser(old.number, s.user._id))!;
    const view = toOrderView(stored, null, clock.now(), true, s.user);
    expect(view.totals).toEqual(old.totals);
    expect(view.totals.prepaidDiscountPaise ?? 0).toBe(0);
    expect(view.lines[0]).toMatchObject({ mrpPaise: 40_700, unitPaise: 38_700, qty: 2 });
    const staff = await buildStaffOrderView(stored, clock.now());
    expect(staff.itemsLabel).toBe("Sacuwin 100 × 2");
    expect(staff.lines.map(pickText)).toEqual(["2 strips (28 tablets)"]);
    expect(staff.payablePaise).toBe(77_400);
  });

  it("gives the online discount only to an order paid online, at the server's amount", async () => {
    await fillCart(s.user._id, [["bemptor-r40", 2]]);
    const place = async (o: Parameters<typeof placeInput>[1]) =>
      placeOrder({ user: s.user, input: await placeInput(s, o), now: clock.now() });

    // Each method is confirmed at its own amount only; the refusal carries both fresh totals.
    for (const o of [
      { method: "cod", expectedPayablePaise: 245_700 },
      { method: "prepaid", expectedPayablePaise: 273_000 },
    ] as const) {
      expect(await place(o)).toMatchObject({
        ok: false,
        error: "price_changed",
        cart: { totals: { payablePaise: 273_000 } },
        prepaidTotals: { payablePaise: 245_700 },
      });
    }
    const cod = await place({ method: "cod" });
    if (!cod.ok) throw new Error(cod.error);
    expect(cod.order.totals.payablePaise).toBe(273_000);
    expect(cod.order.totals).not.toHaveProperty("prepaidDiscountPaise");
  });

  it("judges the cash limit on the cash amount, and offers nothing while online is off", async () => {
    // 4 packs: Rs 5,460 in cash, over the limit, though Rs 4,914 online is under it.
    await fillCart(s.user._id, [["bemptor-r40", 4]]);
    const input = await placeInput(s, { method: "cod" });
    expect(await placeOrder({ user: s.user, input, now: clock.now() })).toEqual({
      ok: false,
      error: "cod_limit",
    });
    const on = await getCheckout(s.user, clock.now(), { onlineEnabled: true });
    expect(on.payment.cod.allowed).toBe(false);
    expect(on.payment.prepaidTotals?.payablePaise).toBe(491_400);

    const off = await getCheckout(s.user, clock.now(), { onlineEnabled: false });
    expect(off.payment.prepaidTotals).toBeNull();
    delete process.env.ONLINE_PAYMENTS_PREVIEW;
    resetEnvForTests();
    const refused = await placeOrder({
      user: s.user,
      input: { ...input, expectedPayablePaise: 1 },
      now: clock.now(),
    });
    expect(refused).not.toHaveProperty("prepaidTotals");
  });
});
