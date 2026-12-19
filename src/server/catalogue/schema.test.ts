import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CATEGORY_LIST } from "./categories.ts";
import { CatalogueJson, MediaSrc, Product, ProductImage, ProductJson } from "./schema.ts";

const repoRoot = resolve(fileURLToPath(import.meta.url), "../../../..");
const raw = JSON.parse(readFileSync(resolve(repoRoot, "data/products.json"), "utf8"));
const issuePaths = (r: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  r.error?.issues.map((i) => i.path.join(".")) ?? [];
const sacuwin = () =>
  structuredClone(raw.products.find((p: { slug: string }) => p.slug === "sacuwin-50"));

describe("CatalogueJson", () => {
  it("parses data/products.json", () => {
    const c = CatalogueJson.parse(raw);
    expect(c.products).toHaveLength(52);
    expect(new Set(c.products.map((p) => p.slug)).size).toBe(52);
    expect(new Set(c.products.map((p) => p.category))).toEqual(
      new Set([
        "cardiology",
        "diabetology",
        "ophthalmology",
        "respiratory",
        "gastroenterology",
        "orthopaedics",
        "urology",
      ]),
    );
  });

  it("rejects duplicate slugs", () => {
    const dup = { ...raw, products: [raw.products[0], raw.products[0]] };
    const r = CatalogueJson.safeParse(dup);
    expect(r.success).toBe(false);
    expect(issuePaths(r)).toContain("products");
  });
});

describe("ProductJson", () => {
  it("accepts the sacuwin-50 entry and a null MRP", () => {
    expect(ProductJson.safeParse(sacuwin()).success).toBe(true);
    expect(ProductJson.safeParse({ ...sacuwin(), mrpSource: "price-list" }).success).toBe(true);
    expect(
      ProductJson.safeParse({ ...sacuwin(), mrpPaise: null, mrpSource: "default" }).success,
    ).toBe(true);
  });

  it("rejects an extra key with an unrecognized_keys issue", () => {
    const r = ProductJson.safeParse({ ...sacuwin(), price: 26100 });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.code)).toContain("unrecognized_keys");
  });

  it.each([
    ["mrp below minimum", { mrpPaise: 2099 }, "mrpPaise"],
    ["a strip whose count cannot be read", { packLabel: "Strip of ten tablets" }, "packLabel"],
    ["hero not in images", { heroImage: "assets/products/original/nope.webp" }, "heroImage"],
    ["H without rx", { schedule: "H", rxRequired: false }, "rxRequired"],
    ["H1 without rx", { schedule: "H1", rxRequired: false }, "rxRequired"],
    ["bad slug", { slug: "Sacuwin 50" }, "slug"],
    ["unknown category", { category: "dermatology" }, "category"],
    ["admin source", { mrpSource: "admin" }, "mrpSource"],
    ["null mrp with pack source", { mrpPaise: null }, "mrpSource"],
    ["mrp with default source", { mrpSource: "default" }, "mrpSource"],
    ["null mrp with price-list source", { mrpPaise: null, mrpSource: "price-list" }, "mrpSource"],
  ])("rejects %s", (_n, patch, path) => {
    const r = ProductJson.safeParse({ ...sacuwin(), ...patch });
    expect(r.success).toBe(false);
    expect(issuePaths(r)).toContain(path);
  });
});

describe("Product", () => {
  const doc = () => ({
    slug: "sacuwin-50",
    name: "Sacuwin 50",
    familySlug: "sacuwin",
    variantLabel: "50",
    category: "cardiology",
    composition: [{ ingredient: "Sacubitril", strength: "50 mg" }],
    dosageForm: "Tablet",
    packLabel: "Strip of 10 tablets",
    mrpPaise: 28100,
    mrpSource: "admin",
    schedule: "H",
    rxRequired: true,
    manufacturer: null,
    marketer: "Aarvion Pharmaceuticals",
    images: [{ src: "/products/sacuwin-50/0123abcd.webp", width: 1000, height: 1000, alt: "x" }],
    cutout: null,
    imageSource: "aarvion",
    active: true,
    sortOrder: 6,
    internalNotes: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  it("accepts a valid document", () => {
    expect(Product.safeParse(doc()).success).toBe(true);
  });

  it.each(["pack-back-panel", "price-list", "default", "admin"])(
    "accepts mrpSource %s",
    (mrpSource) => {
      expect(Product.safeParse({ ...doc(), mrpSource }).success).toBe(true);
    },
  );

  it("rejects a non-hashed image src", () => {
    const d = doc();
    d.images[0]!.src = "/assets/x.webp";
    const r = Product.safeParse(d);
    expect(r.success).toBe(false);
    expect(issuePaths(r)).toContain("images.0.src");
  });

  it("rejects H without rx", () => {
    const r = Product.safeParse({ ...doc(), rxRequired: false });
    expect(r.success).toBe(false);
    expect(issuePaths(r)).toContain("rxRequired");
  });

  it("rejects an MRP below the minimum", () => {
    const r = Product.safeParse({ ...doc(), mrpPaise: 2099 });
    expect(r.success).toBe(false);
    expect(issuePaths(r)).toContain("mrpPaise");
  });
});

describe("CATEGORY_LIST", () => {
  it("matches the spec table", () => {
    expect(CATEGORY_LIST).toEqual([
      { slug: "cardiology", name: "Heart care", status: "live", sortOrder: 1 },
      { slug: "diabetology", name: "Diabetes care", status: "live", sortOrder: 2 },
      { slug: "ophthalmology", name: "Eye care", status: "live", sortOrder: 3 },
      { slug: "respiratory", name: "Respiratory care", status: "live", sortOrder: 4 },
      { slug: "gastroenterology", name: "Digestive care", status: "live", sortOrder: 5 },
      { slug: "orthopaedics", name: "Bone and joint care", status: "live", sortOrder: 6 },
      { slug: "urology", name: "Urinary care", status: "live", sortOrder: 7 },
      { slug: "pain-management", name: "Pain Management", status: "hidden", sortOrder: 8 },
    ]);
  });

  it("uses no therapy-area words in visible names", () => {
    for (const c of CATEGORY_LIST.filter((c) => c.status !== "hidden")) {
      expect(c.name).not.toMatch(/therapy|cardiology|diabetology|ophthalmology/i);
    }
  });

  it("groups slugs by status", () => {
    const by = (s: string) => CATEGORY_LIST.filter((c) => c.status === s).map((c) => c.slug);
    expect(by("live")).toEqual([
      "cardiology",
      "diabetology",
      "ophthalmology",
      "respiratory",
      "gastroenterology",
      "orthopaedics",
      "urology",
    ]);
    expect(by("coming_soon")).toEqual([]);
    expect(by("hidden")).toEqual(["pain-management"]);
  });
});

describe("MediaSrc and ProductImage.src", () => {
  it("MediaSrc takes only /media/products/<slug>/(cutout-)<sha8>.webp", () => {
    for (const src of [
      "/media/products/hyloage/0a1b2c3d.webp",
      "/media/products/vildage-m-50-1000/cutout-0a1b2c3d.webp",
    ]) {
      expect(MediaSrc.safeParse(src).success, src).toBe(true);
    }
    for (const src of [
      "/media/rx/u/x.webp",
      "https://x/y.webp",
      "//evil.example/media/products/a/0a1b2c3d.webp",
      "/media/products/a/b/0a1b2c3d.webp",
      "/media/products/hyloage/0A1B2C3D.webp",
      "/media/products/hyloage/0a1b2c3d.png",
      "/products/hyloage/0a1b2c3d.webp",
    ]) {
      expect(MediaSrc.safeParse(src).success, src).toBe(false);
    }
  });

  it("ProductImage.src accepts the seed's /products/ paths and /media/products/ paths only", () => {
    const image = (src: string) => ({ src, width: 100, height: 100, alt: "Pack" });
    expect(ProductImage.safeParse(image("/products/hyloage/0a1b2c3d.webp")).success).toBe(true);
    expect(ProductImage.safeParse(image("/media/products/hyloage/0a1b2c3d.webp")).success).toBe(
      true,
    );
    expect(ProductImage.safeParse(image("/media/rx/u/x.webp")).success).toBe(false);
    expect(ProductImage.safeParse(image("https://x/y.webp")).success).toBe(false);
  });
});
