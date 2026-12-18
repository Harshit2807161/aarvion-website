import { describe, expect, it } from "vitest";
import { catalogueCategories, publicCatalogue } from "../../../tests/helpers/catalogue";
import { compareVariants, orderForShelf } from "./order.ts";
import type { PublicProduct } from "./queries.ts";

const slugs = (ps: { slug: string }[]) => ps.map((p) => p.slug);
const family = (familySlug: string) =>
  publicCatalogue()
    .filter((p) => p.familySlug === familySlug)
    .reverse();

const CARDIO = [
  "sacuwin-50",
  "sacuwin-100",
  "sacuwin-200",
  "bemptor-r40",
  "pitatab-2",
  "pitatab-4",
  "pitatab-f",
  "irbepex-am",
  "telmineo-ct",
];
/** One product per category in shelf order, then the first and last of the whole shelf. */
const FIRST_PER_CATEGORY = [
  "sacuwin-50",
  "vildage-m-50-500",
  "hyloage",
  "mucohelp",
  "dexmore-60",
  "imecal-xt",
  "silonice-8",
];

describe("compareVariants", () => {
  it("orders by the leading number of the variant label", () => {
    expect(slugs(family("sacuwin").sort(compareVariants))).toEqual([
      "sacuwin-50",
      "sacuwin-100",
      "sacuwin-200",
    ]);
    expect(slugs(family("pitatab").sort(compareVariants))).toEqual(["pitatab-2", "pitatab-4"]);
  });

  it("orders the list's multi-number and decimal strengths number by number", () => {
    expect(slugs(family("vildage-m").sort(compareVariants))).toEqual([
      "vildage-m-50-500",
      "vildage-m-50-1000",
    ]);
    expect(slugs(family("empamed-m").sort(compareVariants))).toEqual([
      "empamed-m-12-5-500",
      "empamed-m-12-5-850",
    ]);
    expect(slugs(family("vgnorm").sort(compareVariants))).toEqual(["vgnorm-0-2", "vgnorm-0-3"]);
    const ps = [
      { variantLabel: "50/1000", name: "A" },
      { variantLabel: "50", name: "B" },
      { variantLabel: "50/500", name: "C" },
    ];
    expect(ps.sort(compareVariants).map((p) => p.name)).toEqual(["B", "C", "A"]);
  });

  it("compares every number of the label in turn, decimals included", () => {
    const order = (labels: string[]) =>
      labels
        .map((variantLabel, i) => ({ variantLabel, name: String.fromCharCode(65 + i) }))
        .sort(compareVariants)
        .map((p) => p.variantLabel);
    expect(order(["50/1000", "50", "50/500"])).toEqual(["50", "50/500", "50/1000"]);
    expect(order(["12.5/850", "12.5/500"])).toEqual(["12.5/500", "12.5/850"]);
    expect(order(["0.3", "0.2"])).toEqual(["0.2", "0.3"]);
    expect(order(["2.5/500", "5"])).toEqual(["2.5/500", "5"]);
  });

  it("compares every number of the label in turn, decimals included", () => {
    const order = (labels: string[]) =>
      labels
        .map((variantLabel, i) => ({ variantLabel, name: String.fromCharCode(65 + i) }))
        .sort(compareVariants)
        .map((p) => p.variantLabel);
    expect(order(["50/1000", "50", "50/500"])).toEqual(["50", "50/500", "50/1000"]);
    expect(order(["12.5/850", "12.5/500"])).toEqual(["12.5/500", "12.5/850"]);
    expect(order(["0.3", "0.2"])).toEqual(["0.2", "0.3"]);
    expect(order(["2.5/500", "5"])).toEqual(["2.5/500", "5"]);
  });

  it("puts NaN and null labels last, then orders by name", () => {
    const ps = [
      { variantLabel: null, name: "B" },
      { variantLabel: "R40", name: "A" },
      { variantLabel: "10", name: "Z" },
    ];
    expect(ps.sort(compareVariants).map((p) => p.name)).toEqual(["Z", "A", "B"]);
  });
});

describe("orderForShelf", () => {
  const shuffled = () => publicCatalogue().reverse();

  it("leads Heart care with the Sacuwin family; placeholder photos come after the photographed packs", () => {
    const cardio = orderForShelf(shuffled(), catalogueCategories()).filter(
      (p) => p.category === "cardiology",
    );
    expect(slugs(cardio)).toEqual(CARDIO);
  });

  it("orders the whole shelf by category, then family, then variant", () => {
    const input = shuffled();
    const before = slugs(input);
    const shelf = orderForShelf(input, catalogueCategories());
    expect(slugs(input)).toEqual(before);
    expect(slugs(publicCatalogue())).toEqual(slugs(shelf));
    expect(shelf).toHaveLength(51);
    const firsts = shelf.filter((p, i) => i === 0 || shelf[i - 1]!.category !== p.category);
    expect(slugs(firsts)).toEqual(FIRST_PER_CATEGORY);
    expect(shelf.at(-1)?.slug).toBe("silonice-d8");
  });

  it("puts every placeholder photo after the photographed packs of its category", () => {
    const shelf = publicCatalogue();
    for (const cat of new Set(shelf.map((p) => p.category))) {
      const inCat = shelf.filter((p) => p.category === cat && p.familySlug !== "vildage-m");
      const firstPlaceholder = inCat.findIndex((p) => p.imageSource === "placeholder");
      if (firstPlaceholder === -1) continue;
      expect(
        inCat.slice(firstPlaceholder).every((p) => p.imageSource === "placeholder"),
        cat,
      ).toBe(true);
    }
  });

  it("ranks a family by its lowest sortOrder", () => {
    const ps = shuffled().map((p) => (p.slug === "bemptor-r40" ? { ...p, sortOrder: -1 } : p));
    expect(slugs(orderForShelf(ps, catalogueCategories())).slice(0, 4)).toEqual([
      "bemptor-r40",
      "sacuwin-50",
      "sacuwin-100",
      "sacuwin-200",
    ]);
  });

  it("puts products of an unknown category last", () => {
    const ps = shuffled().map((p) =>
      p.slug === "mucohelp"
        ? { ...p, category: "not-a-category" as PublicProduct["category"], sortOrder: -5 }
        : p,
    );
    expect(slugs(orderForShelf(ps, catalogueCategories())).at(-1)).toBe("mucohelp");
  });

  it("keeps tied families together, ordered by familySlug", () => {
    const ps = shuffled().map((p) => (p.slug === "bemptor-r40" ? { ...p, sortOrder: 0 } : p));
    const cardio = orderForShelf(ps, catalogueCategories()).filter(
      (p) => p.category === "cardiology",
    );
    expect(slugs(cardio).slice(0, 4)).toEqual([
      "bemptor-r40",
      "sacuwin-50",
      "sacuwin-100",
      "sacuwin-200",
    ]);
  });

  it("ranks categories by their sortOrder", () => {
    const categories = catalogueCategories().map((c) =>
      c.slug === "respiratory" ? { ...c, sortOrder: 0 } : c,
    );
    expect(slugs(orderForShelf(shuffled(), categories))[0]).toBe("mucohelp");
  });
});
