import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cartTotals } from "./cart-totals.ts";
import { packText, percentOff, readPack, saleUnit } from "./pricing.ts";

const { products } = JSON.parse(readFileSync("data/products.json", "utf8")) as {
  products: { slug: string; packLabel: string; mrpPaise: number; active: boolean }[];
};
const one = (mrpPaise: number) => saleUnit({ mrpPaise, packLabel: "10 ml" });

describe("readPack", () => {
  it.each([
    ["Strip of 15 tablets", 2, 15, "tablets"],
    ["Strip of 10 tablets", 3, 10, "tablets"],
    ["Strip of 10 capsules", 3, 10, "capsules"],
    ["Strip of 14 tablets", 3, 14, "tablets"],
    ["Strip of 7 tablets", 5, 7, "tablets"],
    ["Strip of 30 tablets", 1, 30, "tablets"],
    ["Strip of 45 tablets", 1, 45, "tablets"],
    ["strip of 10 Tablets", 3, 10, "tablets"],
  ])("%s needs %i strips to reach 30", (label, strips, count, noun) => {
    expect(readPack(label)).toEqual({ strips, count, noun });
  });

  it.each(["10 ml", "200 ml", "Bottle of 30 tablets", "Tube of 5 µg"])(
    "%s is sold singly",
    (label) => {
      expect(readPack(label)).toEqual({ strips: 1, count: 0, noun: "" });
    },
  );

  it.each([
    "Strip of ten tablets",
    "Strip of 0 tablets",
    "Strip of 10",
    "Strip of 10 tabs",
    "Strips of 10 tablets",
    "Strip of 10 tablets x 3",
    " Strip of 10 tablets",
    "10 tablets strip",
  ])("%j cannot be read, so it is never taken for a single", (label) => {
    expect(readPack(label)).toBeNull();
    expect(() => saleUnit({ mrpPaise: 40700, packLabel: label })).toThrow(RangeError);
  });

  it("reads every product: 30 tablets or more in strips, never a spare strip", () => {
    expect(products.filter((p) => p.active)).toHaveLength(51);
    for (const { slug, packLabel } of products) {
      const pack = readPack(packLabel)!;
      expect(pack, slug).not.toBeNull();
      if (!packLabel.startsWith("Strip")) expect(pack, slug).toMatchObject({ strips: 1, count: 0 });
      else {
        expect(pack.strips * pack.count, slug).toBeGreaterThanOrEqual(30);
        expect((pack.strips - 1) * pack.count, slug).toBeLessThan(30);
      }
    }
  });
});

describe("packText", () => {
  it("says what one pack holds", () => {
    expect(packText("Strip of 10 tablets", 3)).toBe("Pack of 3 strips (30 tablets)");
    expect(packText("Strip of 7 tablets", 5)).toBe("Pack of 5 strips (35 tablets)");
    expect(packText("Strip of 10 capsules", 3)).toBe("Pack of 3 strips (30 capsules)");
  });
  it("is the label for one strip or bottle, as orders placed before packs read", () => {
    expect(packText("Strip of 10 tablets", 1)).toBe("Strip of 10 tablets");
    expect(packText("10 ml", 1)).toBe("10 ml");
  });
});

describe("saleUnit", () => {
  it("subtracts Rs 20 from the MRP", () => {
    expect(one(28100)).toEqual({ stripsPerPack: 1, mrpPaise: 28100, unitPaise: 26100 });
    expect(one(2100).unitPaise).toBe(100);
  });

  it.each([2099, 0, -2000, 28100.5, NaN, Infinity])("rejects %s", (bad) => {
    expect(() => one(bad)).toThrow(RangeError);
  });

  it("prices every listed product at MRP - Rs 20", () => {
    expect(products).toHaveLength(52);
    for (const p of products) expect(saleUnit(p).unitPaise, p.slug).toBe(p.mrpPaise - 2000);
  });
});

describe("percentOff", () => {
  // The 11 catalogue MRPs from the v2 review; the tag never rounds up.
  it.each([
    [28100, 7],
    [40700, 4],
    [29000, 6],
    [38000, 5],
    [63000, 3],
    [18500, 10],
    [42500, 4],
    [41600, 4],
    [26300, 7],
    [20900, 9],
    [117900, 1],
  ])("MRP %i paise is %i%% off", (mrp, pct) => {
    expect(percentOff(mrp)).toBe(pct);
  });

  it("handles the range edges: 95% at the smallest valid MRP, 1% at Rs 2,000, 0 above", () => {
    expect(percentOff(2100)).toBe(95);
    expect(percentOff(200000)).toBe(1);
    expect(percentOff(200001)).toBe(0);
  });

  it("floors: 4.9% off shows 4%", () => {
    expect(percentOff(40800)).toBe(4);
  });
});

describe("cartTotals", () => {
  it("sums packs, MRP, the Rs 20 per pack discount and the payable amount", () => {
    expect(
      cartTotals([
        { mrpPaise: 40700, packLabel: "10 ml", qty: 2 },
        { mrpPaise: 26300, packLabel: "10 ml", qty: 1 },
      ]),
    ).toEqual({
      packs: 3,
      mrpPaise: 107700,
      discountPaise: 6000,
      discountPerPackPaise: 2000,
      deliveryPaise: 0,
      payablePaise: 101700,
    });
  });

  it("payable is the sum of each unit price times qty", () => {
    const items = [
      { mrpPaise: 28100, packLabel: "10 ml", qty: 4 },
      { mrpPaise: 2100, packLabel: "10 ml", qty: 10 },
    ];
    expect(cartTotals(items).payablePaise).toBe(
      one(28100).unitPaise * 4 + one(2100).unitPaise * 10,
    );
  });

  it("the discount is always Rs 20 times the packs, and MRP minus discount is the payable", () => {
    const mrps = [2100, 2500, 28100, 40400, 99999, 200000, 250000];
    let seed = 12345; // fixed LCG, so a failure reproduces
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let round = 0; round < 200; round++) {
      const items = Array.from({ length: next(6) }, () => ({
        mrpPaise: mrps[next(mrps.length)]!,
        packLabel: "10 ml",
        qty: next(11),
      }));
      const t = cartTotals(items);
      expect(t.discountPaise).toBe(2000 * t.packs);
      expect(t.mrpPaise - t.discountPaise).toBe(t.payablePaise);
    }
  });

  it("an empty cart is all zeros, with the per-pack discount still stated", () => {
    expect(cartTotals([])).toEqual({
      packs: 0,
      mrpPaise: 0,
      discountPaise: 0,
      discountPerPackPaise: 2000,
      deliveryPaise: 0,
      payablePaise: 0,
    });
  });

  it("throws RangeError for an MRP that cannot carry a price", () => {
    expect(() => cartTotals([{ mrpPaise: 2099, packLabel: "10 ml", qty: 1 }])).toThrow(RangeError);
  });

  it.each([-1, 1.5, Number.NaN])("throws RangeError for a quantity of %s", (qty) => {
    expect(() => cartTotals([{ mrpPaise: 40700, packLabel: "10 ml", qty }])).toThrow(RangeError);
  });
});
