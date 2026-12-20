import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../..");
const files = [
  ...globSync("src/app/**/*.{ts,tsx}", { cwd: root }),
  ...globSync("src/components/**/*.{ts,tsx}", { cwd: root }),
].filter((f) => !/\.test\.tsx?$/.test(f));

/**
 * Every displayed price and % off derives from saleUnit and PERCENT_OFF in
 * src/server/catalogue/pricing.ts. UI code takes a product's MRP and label and renders them through
 * StampPrice, PriceInline or Rupees; it never reads a stored price or re-derives one.
 */
describe("price source", () => {
  it("scans the UI sources", () => {
    expect(files.length).toBeGreaterThan(5);
  });

  it.each([["pricePaise"], ["PERCENT_OFF \\*"], ["- 2000"], ["less ₹20"], ["\\* 0\\.7"]])(
    "no UI file contains %s",
    (needle) => {
      const hits = files.filter((f) => readFileSync(path.join(root, f), "utf8").match(needle));
      expect(hits).toEqual([]);
    },
  );
});

/**
 * Review I2 (2026-12-17): MRPs now come from the owner's product list as well as from packs, and
 * 21 products have no pack photo, so no copy may say the MRP is the one printed on the pack. The
 * price rule reads the same everywhere (wording to be approved by the owner; terms by counsel).
 */
describe("the price rule's wording", () => {
  const PRICE_RULE = "Each price is 30% off the product’s MRP.";
  const source = (f: string) => readFileSync(path.join(root, f), "utf8").replace(/\s+/g, " ");

  it("never says the MRP is printed on the pack", () => {
    const hits = files.filter((f) =>
      /MRP printed on|printed on (?:the pack|it), less/.test(source(f)),
    );
    expect(hits).toEqual([]);
  });

  it.each([
    ["src/components/home/rails.tsx"],
    ["src/components/catalogue/category-view.tsx"],
    ["src/app/(store)/category/[slug]/page.tsx"],
    ["src/app/(store)/legal/terms/page.tsx"],
  ])("%s states it as the one sentence", (f) => {
    expect(source(f)).toContain(PRICE_RULE);
  });
});
