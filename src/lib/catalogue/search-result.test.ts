import { describe, expect, it } from "vitest";
import { publicCatalogue } from "../../../tests/helpers/catalogue";
import { MAX_RESULTS, searchProducts, toSearchResult, withinOneEdit } from "./search-result";

const NB = "\u00a0";
const product = (slug: string) => {
  const p = publicCatalogue().find((x) => x.slug === slug);
  if (!p) throw new Error(`no ${slug} in the seed catalogue`);
  return p;
};

describe("toSearchResult", () => {
  it("keeps only what the search shows, with the selling price from the MRP", () => {
    const p = product("sacuwin-100");
    expect(toSearchResult(p)).toEqual({
      slug: "sacuwin-100",
      name: "Sacuwin 100",
      salt: "Sacubitril (as sodium) 49 mg + Valsartan 51 mg",
      pack: `Strip of 14${NB}tablets`,
      mrpPaise: 40700,
      pricePaise: 38700,
      image: p.cutout,
    });
  });

  it("carries no composition array, notes or MRP source", () => {
    const keys = Object.keys(toSearchResult(product("sacuwin-100")));
    expect(keys).not.toContain("composition");
    expect(keys).not.toContain("internalNotes");
    expect(keys).not.toContain("mrpSource");
  });
});

describe("searchProducts", () => {
  const many = Array.from({ length: 30 }, (_, i) => ({
    ...product("sacuwin-100"),
    slug: `sacuwin-${i}`,
  }));

  it("returns at most 20 hits, first in the given order", () => {
    const hits = searchProducts(many, "sacu", null);
    expect(MAX_RESULTS).toBe(20);
    expect(hits).toHaveLength(20);
    expect(hits[0]!.slug).toBe("sacuwin-0");
    expect(hits[19]!.slug).toBe("sacuwin-19");
  });

  it("matches a strength as a whole number: 5 does not match 50", () => {
    const all = publicCatalogue();
    // Not Lobemed-0.5 or Empamed-M 12.5/500: a decimal is one strength.
    expect(searchProducts(all, "", "5").map((r) => r.slug)).toEqual([
      "empamed-l-10-5",
      "empamed-l-25-5",
      "linasure-5",
    ]);
    expect(searchProducts(all, "", "50").map((r) => r.slug)).toEqual([
      "sacuwin-50",
      "vildage-m-50-500",
      "vildage-m-50-1000",
      "istaglip-50",
      "istaglip-m-50-500",
      "istaglip-m-50-1000",
      "vildage-50",
      "qcerin-50",
    ]);
  });

  it("gives nothing for no query and no strength", () => {
    expect(searchProducts(many, " .* ", null)).toEqual([]);
  });

  it("offers brands one typo away when the exact search finds nothing", () => {
    const all = publicCatalogue();
    const slugs = (q: string) => searchProducts(all, q, null).map((r) => r.slug);
    expect(slugs("sacuwn")).toEqual(["sacuwin-50", "sacuwin-100", "sacuwin-200"]);
    expect(slugs("hyloge")).toEqual(["hyloage", "hyloage-pg"]);
    expect(slugs("scauwin 100")).toEqual(["sacuwin-100"]);
  });

  it("keeps the typo fallback narrow: exact hits win, short words and unknown words stay empty", () => {
    const all = publicCatalogue();
    const slugs = (q: string) => searchProducts(all, q, null).map((r) => r.slug);
    // "hylo" matches exactly; a typo is judged against the whole brand, so "hylx" is not near it.
    expect(slugs("hylo")).toEqual(["hyloage", "hyloage-pg"]);
    expect(slugs("hylx")).toEqual([]);
    // Only the brand counts, not the form: "drips" is not offered every eye drop.
    expect(slugs("drips")).toEqual([]);
    expect(slugs("xqzzv")).toEqual([]);
    expect(slugs("sacuwxyz")).toEqual([]);
  });
});

describe("searchProducts: approximate", () => {
  it("flags every typo match, which can be a different medicine, and no exact match", () => {
    const near = searchProducts(publicCatalogue(), "hloage", null);
    expect(near.map((r) => r.slug)).toContain("oloage-kt");
    expect(near.every((r) => r.approximate)).toBe(true);
    const exact = searchProducts(publicCatalogue(), "hyloage", null);
    expect(exact.length).toBeGreaterThan(0);
    expect(exact.some((r) => "approximate" in r)).toBe(false);
  });
});

describe("withinOneEdit", () => {
  it("allows one substitution, insertion, deletion or swap of neighbours, and no more", () => {
    expect(withinOneEdit("sacuwin", "sacuwin")).toBe(true);
    expect(withinOneEdit("sacuwn", "sacuwin")).toBe(true);
    expect(withinOneEdit("sacuwiin", "sacuwin")).toBe(true);
    expect(withinOneEdit("sacuwon", "sacuwin")).toBe(true);
    expect(withinOneEdit("scauwin", "sacuwin")).toBe(true);
    expect(withinOneEdit("scuwn", "sacuwin")).toBe(false);
    expect(withinOneEdit("sacuwinxx", "sacuwin")).toBe(false);
  });
});
