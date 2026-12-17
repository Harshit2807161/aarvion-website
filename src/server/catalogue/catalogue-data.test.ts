import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { findClaims, findSlugClaims, findStaffCopyClaims, hasInvisibleChars } from "@/lib/claims";
import type { ImageManifest } from "../../../scripts/sync-product-images.ts";
import { CATEGORY_LIST } from "./categories.ts";
import { CatalogueJson, type CategorySlug } from "./schema.ts";

// Pins data/products.json to the owner's product list (xlsx of 2026-12-17, 51 rows) and the
// rulings in docs/decisions/rulings.md ("Catalogue swap to the owner's xlsx"): every row is listed;
// a row the owner sent no photo for shows the shared placeholder pack until its photo arrives.

const root = resolve(fileURLToPath(import.meta.url), "../../../..");
const read = (f: string): unknown => JSON.parse(readFileSync(resolve(root, f), "utf8"));
const catalogue = CatalogueJson.parse(read("data/products.json"));
const manifest = read("data/product-images.json") as ImageManifest;
const PLACEHOLDER_IMAGE = "assets/products/placeholder/pack.webp";
const bySlug = new Map(catalogue.products.map((p) => [p.slug, p]));

/** Every xlsx row: slug, MRP in rupees, therapy area, and whether the owner sent its photo. */
const XLSX: readonly [string, number, CategorySlug, "photo" | "no-photo"][] = [
  ["empamed-10", 165, "diabetology", "no-photo"],
  ["empamed-25", 266, "diabetology", "no-photo"],
  ["empamed-l-10-5", 199, "diabetology", "no-photo"],
  ["empamed-l-25-5", 290, "diabetology", "no-photo"],
  ["empamed-m-12-5-500", 194, "diabetology", "no-photo"],
  ["empamed-m-12-5-850", 216, "diabetology", "no-photo"],
  ["empamed-s-25-100", 410, "diabetology", "no-photo"],
  ["glyciwin-m1", 78, "diabetology", "photo"],
  ["glyciwin-m2", 112, "diabetology", "photo"],
  ["istaglip-100", 145, "diabetology", "photo"],
  ["istaglip-50", 103, "diabetology", "photo"],
  ["istaglip-d-10-100", 245, "diabetology", "photo"],
  ["istaglip-m-50-1000", 199, "diabetology", "photo"],
  ["istaglip-m-50-500", 195, "diabetology", "photo"],
  ["linasure-2-5-500", 154, "diabetology", "no-photo"],
  ["linasure-5", 191, "diabetology", "no-photo"],
  ["lobemed-0-5", 110, "diabetology", "photo"],
  ["natesure-forte", 320, "diabetology", "photo"],
  ["natesure-plus", 298, "diabetology", "photo"],
  ["natesure-m-60", 265, "diabetology", "photo"],
  ["qdapa-10", 191, "diabetology", "photo"],
  ["repage-2", 285, "diabetology", "no-photo"],
  ["vgnorm-0-3", 154, "diabetology", "no-photo"],
  ["vgnorm-0-2", 127, "diabetology", "no-photo"],
  ["vildage-50", 230, "diabetology", "no-photo"],
  ["vildage-m-50-1000", 263, "diabetology", "no-photo"],
  ["vildage-m-50-500", 279, "diabetology", "photo"],
  ["erdogem", 447, "respiratory", "no-photo"],
  ["erdogem-ab", 465, "respiratory", "no-photo"],
  ["mucohelp", 209, "respiratory", "photo"],
  ["febuneo-40", 240, "orthopaedics", "no-photo"],
  ["imecal-xt", 415, "orthopaedics", "photo"],
  ["qcerin-50", 155, "orthopaedics", "photo"],
  ["dexmore-60", 311, "gastroenterology", "photo"],
  ["qraft", 236, "gastroenterology", "photo"],
  ["bemptor-r40", 650, "cardiology", "photo"],
  ["irbepex-am", 267, "cardiology", "no-photo"],
  ["pitatab-2", 209, "cardiology", "photo"],
  ["pitatab-4", 290, "cardiology", "photo"],
  ["pitatab-f", 326, "cardiology", "photo"],
  ["sacuwin-50", 281, "cardiology", "photo"],
  ["sacuwin-100", 407, "cardiology", "photo"],
  ["sacuwin-200", 290, "cardiology", "photo"],
  ["telmineo-ct", 330, "cardiology", "no-photo"],
  ["hyloage-pg", 497, "ophthalmology", "photo"],
  ["hyloage", 425, "ophthalmology", "photo"],
  ["sysnet-ultra", 279, "ophthalmology", "photo"],
  // Not in the owner's photos, but listed already with their existing packs (ruling R1).
  ["oloage-kt", 209, "ophthalmology", "photo"],
  ["caftop", 263, "ophthalmology", "photo"],
  ["silonice-8", 290, "urology", "photo"],
  ["silonice-d8", 470, "urology", "photo"],
];
const LISTED = XLSX.map((r) => r[0]);
const PLACEHOLDER = XLSX.filter((r) => r[3] === "no-photo").map((r) => r[0]);

describe("data/products.json against the owner's product list (2026-12-17)", () => {
  it("has all 51 rows, plus Bemptor-180 (kept, inactive: orders may name it)", () => {
    expect(XLSX).toHaveLength(51);
    expect(catalogue.products.map((p) => p.slug).toSorted()).toEqual(
      [...XLSX.map((r) => r[0]), "bemptor-180"].toSorted(),
    );
  });

  it("lists exactly the 51 rows", () => {
    expect(LISTED).toHaveLength(51);
    const active = catalogue.products.filter((p) => p.active).map((p) => p.slug);
    expect(active.toSorted()).toEqual(LISTED.toSorted());
  });

  it("keeps Bemptor-180 inactive (not in the list)", () => {
    expect(bySlug.get("bemptor-180")?.active).toBe(false);
  });

  it.each(XLSX)("%s: MRP ₹%i and therapy area %s from the list", (slug, mrp, category) => {
    const p = bySlug.get(slug)!;
    expect(p.mrpPaise).toBe(mrp * 100);
    expect(["pack-back-panel", "price-list"]).toContain(p.mrpSource);
    expect(p.category).toBe(category);
  });

  it("every product is Schedule H and needs a prescription", () => {
    for (const p of catalogue.products)
      expect([p.slug, p.schedule, p.rxRequired]).toEqual([p.slug, "H", true]);
  });

  it("every active product has an image (a photo or the placeholder) and a cutout", () => {
    for (const p of catalogue.products.filter((x) => x.active)) {
      expect(manifest[p.slug]?.photos.length, p.slug).toBeGreaterThan(0);
      expect(manifest[p.slug]?.cutout, p.slug).not.toBeNull();
    }
  });

  it("the owner's photos are the hero of every product they show (imageSource aarvion)", () => {
    const own = LISTED.filter(
      (s) => s !== "caftop" && s !== "oloage-kt" && !PLACEHOLDER.includes(s),
    );
    for (const slug of own) {
      const p = bySlug.get(slug)!;
      expect(p.imageSource, slug).toBe("aarvion");
      expect(p.heroImage, slug).toMatch(
        new RegExp(`^assets/products/original/${slug}--1--portal-\\d+\\.webp$`),
      );
    }
  });

  it("the placeholder set is exactly the 19 rows without a photo, all on the one shared image", () => {
    expect(PLACEHOLDER).toHaveLength(19);
    const onPlaceholder = catalogue.products.filter((p) => p.imageSource === "placeholder");
    expect(onPlaceholder.map((p) => p.slug).toSorted()).toEqual(PLACEHOLDER.toSorted());
    for (const p of onPlaceholder) {
      expect([p.slug, p.images, p.heroImage]).toEqual([
        p.slug,
        [PLACEHOLDER_IMAGE],
        PLACEHOLDER_IMAGE,
      ]);
    }
  });

  it("only the placeholder products use the placeholder image", () => {
    for (const p of catalogue.products.filter((x) => x.imageSource !== "placeholder")) {
      expect(p.images, p.slug).not.toContain(PLACEHOLDER_IMAGE);
    }
  });

  it("every shopper-visible string passes the claims screens", () => {
    for (const p of catalogue.products) {
      const texts = [
        p.name,
        p.dosageForm,
        p.packLabel,
        p.variantLabel,
        ...p.composition.flatMap((c) => [c.ingredient, c.strength]),
      ];
      expect(findStaffCopyClaims(texts), p.slug).toEqual([]);
      expect(
        texts.flatMap((t) => (t ? findClaims(t) : [])),
        p.slug,
      ).toEqual([]);
      expect(
        texts.some((t) => t !== null && hasInvisibleChars(t)),
        p.slug,
      ).toBe(false);
      expect(findSlugClaims([p.slug, p.familySlug]), p.slug).toEqual([]);
    }
  });
});

describe("CATEGORY_LIST against the listed products", () => {
  const withActive = new Set(catalogue.products.filter((p) => p.active).map((p) => p.category));

  it("every live category has an active product (the server's no-empty-shelf guard)", () => {
    for (const c of CATEGORY_LIST.filter((x) => x.status === "live")) {
      expect(withActive.has(c.slug), c.slug).toBe(true);
    }
  });

  it("every category with an active product is live, so no listed product is hidden", () => {
    for (const slug of withActive) {
      expect(CATEGORY_LIST.find((c) => c.slug === slug)?.status, slug).toBe("live");
    }
  });
});
