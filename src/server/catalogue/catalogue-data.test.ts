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

/**
 * Every xlsx row: slug, MRP in rupees, therapy area, whether the owner sent its photo, and which
 * of the owner's photos (`<n>.webp`, the controller's mapping in the brief) it is.
 */
const XLSX: readonly [string, number, CategorySlug, "photo" | "no-photo", number?][] = [
  ["empamed-10", 165, "diabetology", "no-photo"],
  ["empamed-25", 266, "diabetology", "no-photo"],
  ["empamed-l-10-5", 199, "diabetology", "no-photo"],
  ["empamed-l-25-5", 290, "diabetology", "no-photo"],
  ["empamed-m-12-5-500", 194, "diabetology", "no-photo"],
  ["empamed-m-12-5-850", 216, "diabetology", "no-photo"],
  ["empamed-s-25-100", 410, "diabetology", "no-photo"],
  ["glyciwin-m1", 78, "diabetology", "photo", 24],
  ["glyciwin-m2", 112, "diabetology", "photo", 23],
  ["istaglip-100", 145, "diabetology", "photo", 20],
  ["istaglip-50", 103, "diabetology", "photo", 27],
  ["istaglip-d-10-100", 245, "diabetology", "photo", 26],
  ["istaglip-m-50-1000", 199, "diabetology", "photo", 7],
  ["istaglip-m-50-500", 195, "diabetology", "photo", 6],
  ["linasure-2-5-500", 154, "diabetology", "no-photo"],
  ["linasure-5", 191, "diabetology", "no-photo"],
  ["lobemed-0-5", 110, "diabetology", "photo", 22],
  ["natesure-forte", 320, "diabetology", "photo", 12],
  ["natesure-plus", 298, "diabetology", "photo", 11],
  ["natesure-m-60", 265, "diabetology", "photo", 14],
  ["qdapa-10", 191, "diabetology", "photo", 18],
  ["repage-2", 285, "diabetology", "no-photo"],
  ["vgnorm-0-3", 154, "diabetology", "no-photo"],
  ["vgnorm-0-2", 127, "diabetology", "no-photo"],
  ["vildage-50", 230, "diabetology", "no-photo"],
  ["vildage-m-50-1000", 263, "diabetology", "no-photo"],
  ["vildage-m-50-500", 279, "diabetology", "photo", 13],
  ["erdogem", 447, "respiratory", "no-photo"],
  ["erdogem-ab", 465, "respiratory", "no-photo"],
  ["mucohelp", 209, "respiratory", "photo", 21],
  ["febuneo-40", 240, "orthopaedics", "no-photo"],
  ["imecal-xt", 415, "orthopaedics", "photo", 28],
  ["qcerin-50", 155, "orthopaedics", "photo", 29],
  ["dexmore-60", 311, "gastroenterology", "photo", 30],
  ["qraft", 236, "gastroenterology", "photo", 5],
  ["bemptor-r40", 650, "cardiology", "photo", 25],
  ["irbepex-am", 267, "cardiology", "no-photo"],
  ["pitatab-2", 209, "cardiology", "photo", 17],
  ["pitatab-4", 290, "cardiology", "photo", 16],
  ["pitatab-f", 326, "cardiology", "photo", 19],
  ["sacuwin-50", 281, "cardiology", "photo", 4],
  ["sacuwin-100", 407, "cardiology", "photo", 3],
  ["sacuwin-200", 290, "cardiology", "photo", 31],
  ["telmineo-ct", 330, "cardiology", "no-photo"],
  ["hyloage-pg", 497, "ophthalmology", "photo", 2],
  ["hyloage", 425, "ophthalmology", "photo", 15],
  ["sysnet-ultra", 279, "ophthalmology", "photo", 1],
  // Not in the owner's photos: on the placeholder pack, like every other row without one
  // (owner, 2026-12-19). Their earlier Win2Age and unbranded photos stay in assets/ for history.
  ["oloage-kt", 209, "ophthalmology", "no-photo"],
  ["caftop", 263, "ophthalmology", "no-photo"],
  ["silonice-8", 290, "urology", "photo", 9],
  ["silonice-d8", 470, "urology", "photo", 8],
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

  it("the owner's photo the brief maps to each product is its hero (imageSource aarvion)", () => {
    const own = LISTED.filter((s) => !PLACEHOLDER.includes(s));
    for (const slug of own) {
      const p = bySlug.get(slug)!;
      expect(p.imageSource, slug).toBe("aarvion");
      const n = XLSX.find((r) => r[0] === slug)![4];
      expect(n, slug).toBeDefined();
      expect(p.heroImage, slug).toBe(`assets/products/original/${slug}--1--portal-${n}.webp`);
    }
  });

  it("the placeholder set is exactly the 21 rows without a photo, all on the one shared image", () => {
    expect(PLACEHOLDER).toHaveLength(21);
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

  it("names a product without a photo as the list styles it, and takes its composition from the list", () => {
    const names = {
      "empamed-l-10-5": "Empamed L 10/5",
      "empamed-l-25-5": "Empamed L 25/5",
      "empamed-m-12-5-500": "Empamed M 12.5/500",
      "empamed-m-12-5-850": "Empamed M 12.5/850",
      "empamed-s-25-100": "Empamed S 25/100",
      "linasure-2-5-500": "Linasure-2.5/500",
      "vgnorm-0-2": "Vgnorm-0.2",
      "vgnorm-0-3": "Vgnorm 0.3",
    };
    for (const [slug, name] of Object.entries(names))
      expect(bySlug.get(slug)?.name, slug).toBe(name);
    for (const slug of ["empamed-m-12-5-500", "empamed-m-12-5-850"]) {
      expect(bySlug.get(slug)!.composition[1]!.ingredient, slug).toBe("Metformin");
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
