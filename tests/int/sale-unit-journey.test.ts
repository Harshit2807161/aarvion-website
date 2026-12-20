import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildStaffOrderView } from "@/server/admin/orders";
import { getProductBySlug } from "@/server/catalogue/queries";
import { PRODUCTS_COLLECTION } from "@/server/catalogue/collections";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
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
      input: await placeInput(s, { method: "prepaid", expectedPayablePaise: 2 * 136_500 }),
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
    expect(await readFakeOrderAmount(gatewayOrderId)).toBe(273_000);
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
    expect(refunded).toEqual([273_000]);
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
    expect(view.lines[0]).toMatchObject({ mrpPaise: 40_700, unitPaise: 38_700, qty: 2 });
    const staff = await buildStaffOrderView(stored, clock.now());
    expect(staff.itemsLabel).toBe("Sacuwin 100 × 2");
    expect(staff.lines.map(pickText)).toEqual(["2 strips (28 tablets)"]);
    expect(staff.payablePaise).toBe(77_400);
  });
});
