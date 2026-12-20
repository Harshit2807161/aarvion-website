import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cartTotals, prepaidTotals } from "./cart-totals.ts";
import { MIN_MRP_PAISE, PERCENT_OFF, packText, readPack, saleUnit } from "./pricing.ts";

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

  it.each([
    "10 ml",
    "200 ml",
    "30 g",
    "2.5 ml",
    "0.5 g",
    "0.05 ml",
    "Bottle of 30 tablets",
    "bottle of 60 Capsules",
  ])("%s is sold singly", (label) => {
    expect(readPack(label)).toEqual({ strips: 1, count: 0, noun: "" });
  });

  it.each([
    "Strip of ten tablets",
    "Strip of 0 tablets",
    "Strip of 10",
    "Strip of 10 tabs",
    "Strips of 10 tablets",
    "Strip of 10 tablets x 3",
    " Strip of 10 tablets",
    "10 tablets strip",
    "10 tablets",
    "0 ml",
    "0.0 ml",
    ".5 ml",
    "2.5",
    "2,5 ml",
    "2.5.1 ml",
    "10 ml strip",
    "2.5 tablets",
    "Blister of 10 tablets",
    "10 x 10 tablets",
    "Pack of 10 capsules",
    "Stirp of 10 tablets",
    "\u0405trip of 10 tablets",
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
  it("prices the whole pack, not the strip: MRP x strips, then 30% off", () => {
    expect(saleUnit({ mrpPaise: 65000, packLabel: "Strip of 10 tablets" })).toEqual({
      stripsPerPack: 3,
      mrpPaise: 195000,
      unitPaise: 136500,
    });
    expect(one(42500)).toEqual({ stripsPerPack: 1, mrpPaise: 42500, unitPaise: 29700 });
  });

  it("rounds down to a whole rupee, once, on the pack", () => {
    // 3 x Rs 407 = Rs 1,221, 70% = Rs 854.70. Rounding each strip (Rs 284) would give Rs 852.
    expect(saleUnit({ mrpPaise: 40700, packLabel: "Strip of 14 tablets" }).unitPaise).toBe(85400);
    expect(one(40450).unitPaise).toBe(28300);
    expect(one(2100).unitPaise).toBe(1400);
  });

  it.each([2099, 0, -2000, 28100.5, NaN, Infinity])("rejects %s", (bad) => {
    expect(() => one(bad)).toThrow(RangeError);
  });

  it("is never more than 70% of MRP and never a rupee less, for any MRP staff can set", () => {
    for (let mrp = MIN_MRP_PAISE; mrp <= 10_000_000; mrp += 1237) {
      for (const packLabel of ["10 ml", "Strip of 7 tablets", "Strip of 10 tablets"]) {
        const u = saleUnit({ mrpPaise: mrp, packLabel });
        expect(u.unitPaise % 100).toBe(0);
        expect(u.unitPaise * 10).toBeLessThanOrEqual(u.mrpPaise * 7);
        expect((u.unitPaise + 100) * 10).toBeGreaterThan(u.mrpPaise * 7);
      }
    }
  });

  it("prices every listed product, with the ones other tests and pages name pinned", () => {
    expect(PERCENT_OFF).toBe(30);
    const pins: Record<string, [strips: number, mrp: number, price: number]> = {
      "sacuwin-100": [3, 122100, 85400],
      "sacuwin-200": [5, 145000, 101500],
      "bemptor-r40": [3, 195000, 136500],
      "vildage-m-50-500": [2, 55800, 39000],
      "sysnet-ultra": [1, 27900, 19500],
      "glyciwin-m1": [3, 23400, 16300],
      erdogem: [3, 134100, 93800],
    };
    expect(products).toHaveLength(52);
    for (const p of products) {
      const u = saleUnit(p);
      expect(u.mrpPaise, p.slug).toBe(p.mrpPaise * readPack(p.packLabel)!.strips);
      const pin = pins[p.slug];
      if (pin) expect([u.stripsPerPack, u.mrpPaise, u.unitPaise], p.slug).toEqual(pin);
    }
    expect(products.filter((p) => p.slug in pins)).toHaveLength(7);
  });
});

describe("cartTotals", () => {
  it("sums packs, MRP, the discount and the payable amount", () => {
    expect(
      cartTotals([
        { mrpPaise: 40700, packLabel: "10 ml", qty: 2 },
        { mrpPaise: 26300, packLabel: "10 ml", qty: 1 },
      ]),
    ).toEqual({
      packs: 3,
      mrpPaise: 107700,
      discountPaise: 32500,
      discountPercent: 30,
      deliveryPaise: 0,
      payablePaise: 75200,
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

  it("each line is its pack price times qty, and MRP minus discount is the payable", () => {
    const mrps = [2100, 2500, 28100, 40400, 99999, 200000, 250000];
    let seed = 12345; // fixed LCG, so a failure reproduces
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let round = 0; round < 200; round++) {
      const items = Array.from({ length: next(6) }, () => ({
        mrpPaise: mrps[next(mrps.length)]!,
        packLabel: ["10 ml", "Strip of 7 tablets", "Strip of 15 tablets"][next(3)]!,
        qty: next(11),
      }));
      const t = cartTotals(items);
      expect(t.payablePaise).toBe(items.reduce((sum, i) => sum + saleUnit(i).unitPaise * i.qty, 0));
      expect(t.discountPaise * 10).toBeGreaterThanOrEqual(t.mrpPaise * 3);
      expect(t.mrpPaise - t.discountPaise).toBe(t.payablePaise);
    }
  });

  it("an empty cart is all zeros, with the percent still stated", () => {
    expect(cartTotals([])).toEqual({
      packs: 0,
      mrpPaise: 0,
      discountPaise: 0,
      discountPercent: 30,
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

describe("prepaidTotals", () => {
  const of = (mrpPaise: number, qty: number) =>
    cartTotals([{ mrpPaise, packLabel: "Strip of 14 tablets", qty }]);

  it("takes 10% off the payable, rounded down to a whole rupee, as its own line", () => {
    const cod = of(40700, 2); // Rs 1,708; 90% is Rs 1,537.20
    expect(prepaidTotals(cod)).toEqual({
      ...cod,
      prepaidDiscountPaise: 17100,
      payablePaise: 153700,
    });
  });

  it("adds up, and is never more than 90% nor a rupee less, for any total", () => {
    for (let mrp = MIN_MRP_PAISE; mrp < 200_000; mrp += 777) {
      const cod = of(mrp, 3);
      const t = prepaidTotals(cod);
      expect(t.mrpPaise - t.discountPaise - t.prepaidDiscountPaise!).toBe(t.payablePaise);
      expect(t.payablePaise % 100).toBe(0);
      expect(t.payablePaise * 10).toBeLessThanOrEqual(cod.payablePaise * 9);
      expect((t.payablePaise + 100) * 10).toBeGreaterThan(cod.payablePaise * 9);
    }
  });

  it("is never applied twice", () => {
    expect(() => prepaidTotals(prepaidTotals(of(40700, 1)))).toThrow(RangeError);
  });
});
