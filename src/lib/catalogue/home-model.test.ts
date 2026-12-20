import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { publicCatalogue } from "../../../tests/helpers/catalogue";
import { CATEGORY_LIST } from "@/server/catalogue/categories";
import {
  BENTO_LAYOUT,
  bentoTiles,
  homeModel,
  railPlan,
  TILE_ART,
  tileBrands,
  tileImage,
  tileList,
} from "./home-model";

const products = publicCatalogue();
const model = homeModel(products, CATEGORY_LIST);
const group = (slug: string) => model.groups.find((g) => g.category.slug === slug)!.products;

describe("homeModel", () => {
  it("groups the live categories that have products, in sortOrder", () => {
    expect(model.groups.map((g) => g.category.slug)).toEqual([
      "cardiology",
      "diabetology",
      "ophthalmology",
      "respiratory",
      "gastroenterology",
      "orthopaedics",
      "urology",
    ]);
  });

  it("counts every product and knows they all need a prescription", () => {
    expect(model.total).toBe(51);
    expect(model.allRx).toBe(true);
  });

  it("is not all-Rx when one product needs no prescription", () => {
    const otc = products.map((p, i) => (i === 0 ? { ...p, rxRequired: false } : p));
    expect(homeModel(otc, CATEGORY_LIST).allRx).toBe(false);
  });

  it("lists the coming-soon categories by name, hidden ones left out", () => {
    expect(model.comingSoon).toEqual([]);
    const soon = CATEGORY_LIST.map((c) =>
      c.slug === "urology" ? { ...c, status: "coming_soon" as const } : c,
    );
    expect(homeModel(products, soon).comingSoon.map((c) => c.name)).toEqual(["Urinary care"]);
  });

  it("drops a live category that has no products", () => {
    const m = homeModel(
      products.filter((p) => p.category !== "respiratory"),
      CATEGORY_LIST,
    );
    expect(m.groups.map((g) => g.category.slug)).not.toContain("respiratory");
  });
});

describe("tileList", () => {
  it("collapses a strength family and keeps hyphenated names whole", () => {
    expect(tileList(group("cardiology"))).toBe(
      "Sacuwin 50, 100 and 200, Bemptor-R40, Pitatab 2 and 4, Pitatab-F and 2 more",
    );
  });

  it("strips the Eye Drops suffix", () => {
    expect(tileList(group("ophthalmology"))).toBe(
      "Hyloage, Hyloage-PG, Sysnet Ultra, Caftop and 1 more",
    );
  });

  it("names every product of a short list whole", () => {
    expect(tileList(group("respiratory"))).toBe("Mucohelp, Erdogem, Erdogem-AB");
    expect(tileList(group("urology"))).toBe("Silonice 8, Silonice D8");
  });

  it("names four families at most, then how many products are left", () => {
    expect(tileList(group("diabetology"))).toBe(
      "Vildage-M 50/500 and 50/1000, Glyciwin-M1, Glyciwin-M2, Istaglip 50 and 100, Istaglip D 10/100 and 20 more",
    );
    expect(tileList(group("diabetology"), 100)).not.toContain("more");
  });
});

describe("tileBrands (a small tile)", () => {
  it("names two brands without strengths, and says when there are more", () => {
    expect(tileBrands(group("diabetology"))).toEqual({
      names: ["Vildage-M", "Glyciwin-M1"],
      more: true,
    });
    expect(tileBrands(group("respiratory"))).toEqual({
      names: ["Mucohelp", "Erdogem"],
      more: true,
    });
  });

  it("names a shelf of two whole, without the dosage form", () => {
    expect(tileBrands(group("urology"))).toEqual({
      names: ["Silonice 8", "Silonice D8"],
      more: false,
    });
    expect(tileBrands(group("gastroenterology"))).toEqual({
      names: ["Dexmore-60", "Qraft"],
      more: false,
    });
  });
});

describe("tileImage", () => {
  const eye = bentoTiles(model)[1]!.art;

  it("draws every Eye care pack upright, from the cutout in use", () => {
    // Fails when a photo is swapped: run scripts/composite_store_banners.py, then update TILE_ART.
    expect(eye.map((p) => tileImage(p).src)).toEqual([
      expect.stringMatching(/^\/tiles\/sysnet-ultra-upright-[0-9a-f]{8}\.webp$/),
      expect.stringMatching(/^\/tiles\/hyloage-pg-upright-[0-9a-f]{8}\.webp$/),
      expect.stringMatching(/^\/tiles\/hyloage-upright-[0-9a-f]{8}\.webp$/),
    ]);
  });

  it("has the size and the content hash each file really has", async () => {
    for (const art of Object.values(TILE_ART)) {
      const bytes = readFileSync(`public${art.src}`);
      expect(art.src).toContain(createHash("sha256").update(bytes).digest("hex").slice(0, 8));
      const { width, height } = await sharp(bytes).metadata();
      expect({ width, height }, art.src).toEqual({ width: art.width, height: art.height });
    }
  });

  it("falls back to the product's own photo once staff have changed it", () => {
    const cutout = { ...eye[0]!.cutout!, src: "/products/sysnet-ultra/cutout-new.webp" };
    expect(tileImage({ ...eye[0]!, cutout })).toEqual(cutout);
    expect(tileImage({ ...eye[0]!, cutout: null })).toEqual(eye[0]!.images[0]);
  });
});

describe("bentoTiles", () => {
  it("orders the tiles by BENTO_LAYOUT", () => {
    const tiles = bentoTiles(model);
    expect(tiles.map((t) => t.category.slug)).toEqual([
      "cardiology",
      "ophthalmology",
      "diabetology",
      "respiratory",
      "gastroenterology",
      "orthopaedics",
      "urology",
    ]);
    expect(tiles.map((t) => t.tile)).toEqual([
      "tile-cardio",
      "tile-eye",
      "tile-diab",
      "tile-resp",
      "tile-more tile-span-1",
      "tile-more tile-span-1",
      "tile-more tile-span-2",
    ]);
  });

  it("takes the art in layout order", () => {
    const tiles = bentoTiles(model);
    expect(tiles[0]!.art.map((p) => p.slug)).toEqual(BENTO_LAYOUT.cardiology.art);
    expect(tiles[1]!.art.map((p) => p.slug)).toEqual(["sysnet-ultra", "hyloage-pg", "hyloage"]);
  });

  it("draws every tile's art from the owner's own pack photos, never a placeholder or Win2Age pack", () => {
    for (const t of bentoTiles(model)) {
      expect(
        t.art.filter((p) => p.imageSource !== "aarvion").map((p) => p.slug),
        t.tile,
      ).toEqual([]);
    }
  });

  it("skips art slugs that are not in the group", () => {
    const m = homeModel(
      products.filter((p) => p.slug !== "sacuwin-200"),
      CATEGORY_LIST,
    );
    expect(bentoTiles(m)[0]!.art.map((p) => p.slug)).toEqual(["bemptor-r40", "sacuwin-100"]);
  });

  it("spans the extra cells so each row of four is full", () => {
    const without = (slugs: string[]) =>
      bentoTiles(
        homeModel(
          products.filter((p) => !slugs.includes(p.category)),
          CATEGORY_LIST,
        ),
      )
        .filter((t) => t.tile.startsWith("tile-more"))
        .map((t) => t.tile.replace("tile-more ", ""));
    expect(without(["urology"])).toEqual(["tile-span-2", "tile-span-2"]);
    expect(without(["urology", "orthopaedics"])).toEqual(["tile-span-4"]);
    expect(without(["urology", "orthopaedics", "gastroenterology"])).toEqual([]);
  });

  it("puts a live category the layout does not know last, as an extra cell with no art", () => {
    const extraCat = {
      slug: "pain-management",
      name: "Pain care",
      status: "live",
      sortOrder: 0,
    } as const;
    const extra = { ...products[0]!, slug: "x", name: "X", category: "pain-management" } as const;
    const m = homeModel(
      [...products, extra],
      [...CATEGORY_LIST.filter((c) => c.slug !== "pain-management"), extraCat],
    );
    const tiles = bentoTiles(m);
    expect(tiles.at(-1)!.category.slug).toBe("pain-management");
    expect(tiles.at(-1)!.tile).toBe("tile-more tile-span-1");
    expect(tiles.at(-1)!.art).toEqual([]);
  });
});

describe("railPlan", () => {
  const rails = railPlan(model);
  /** The model with only these categories, each cut to `n` products. */
  const cut = (n: Record<string, number>) => ({
    ...model,
    groups: model.groups
      .filter((g) => g.category.slug in n)
      .map((g) => ({ ...g, products: g.products.slice(0, n[g.category.slug]) })),
  });

  it("makes a rail of each category with several products, in category order", () => {
    expect(rails.map((r) => r.id)).toEqual([
      "heart-care",
      "diabetes-care",
      "eye-care",
      "respiratory-care",
      "digestive-care",
      "bone-and-joint-care",
      "urinary-care",
    ]);
    expect(rails.map((r) => r.products.length)).toEqual([9, 27, 5, 3, 2, 3, 2]);
    expect(rails.every((r) => !r.aside && r.extraIds.length === 0)).toBe(true);
  });

  it("puts every single-product category on one shared rail last, with the aside", () => {
    const plan = railPlan(cut({ cardiology: 5, diabetology: 1, ophthalmology: 4, respiratory: 1 }));
    expect(plan.map((r) => r.title)).toEqual([
      "Heart care",
      "Eye care",
      "Diabetes and respiratory care",
    ]);
    expect(plan.map((r) => r.aside)).toEqual([false, false, true]);
    expect(plan.map((r) => r.extraIds)).toEqual([[], [], ["respiratory-care"]]);
    expect(plan[2]!.categories.map((c) => c.slug)).toEqual(["diabetology", "respiratory"]);
  });

  it("cycles the rises through RAIL_RISES", () => {
    expect(rails.map((r) => r.rise)).toEqual([80, 110, 90, 80, 110, 90, 80]);
  });

  it("names three or more single-product groups More medicines", () => {
    const plan = railPlan(cut({ cardiology: 1, diabetology: 1, respiratory: 1 }));
    expect(plan.map((r) => r.title)).toEqual(["More medicines"]);
    expect(plan[0]!.extraIds).toEqual(["diabetes-care", "respiratory-care"]);
  });

  it("gives a lone single-product group its own name and no shared rail when there are none", () => {
    const one = cut({ ophthalmology: 5 });
    expect(railPlan(one).map((r) => r.title)).toEqual(["Eye care"]);
    expect(railPlan(one)[0]!.aside).toBe(false);
    expect(railPlan(cut({ diabetology: 1 })).map((r) => [r.title, r.aside])).toEqual([
      ["Diabetes care", true],
    ]);
  });
});
