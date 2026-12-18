import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { CatalogueJson, ProductImage } from "./schema.ts";
import { placeholderImages } from "./placeholder.ts";
import { planImageSync } from "../../../scripts/sync-product-images.ts";

const root = process.cwd();
const sha8 = (p: string) =>
  createHash("sha256")
    .update(readFileSync(resolve(root, p)))
    .digest("hex")
    .slice(0, 8);

describe("the shared placeholder pack", () => {
  const got = placeholderImages("Vildage-M 50/850")!;

  it("is a fixed, committed pair of files outside public/products", async () => {
    expect(got.images).toEqual([
      {
        src: "/catalogue/placeholder/a3922f95.webp",
        width: 1500,
        height: 1500,
        alt: "Vildage-M 50/850 pack, photo 1 of 1",
      },
    ]);
    expect(got.cutout).toEqual({
      src: "/catalogue/placeholder/cutout-2f435697.webp",
      width: 900,
      height: 526,
      alt: "Vildage-M 50/850 pack",
    });
    for (const img of [got.images[0]!, got.cutout!]) {
      const file = `public${img.src}`;
      expect(existsSync(resolve(root, file)), file).toBe(true);
      const meta = await sharp(resolve(root, file)).metadata();
      expect([meta.width, meta.height]).toEqual([img.width, img.height]);
      expect(img.src).toContain(sha8(file)); // the name is the content hash: caching stays honest
      expect(ProductImage.safeParse(img).success).toBe(true);
    }
  });

  it("is the same picture as assets/products/placeholder (the seed products' copies)", () => {
    expect(sha8("public/catalogue/placeholder/a3922f95.webp")).toBe(
      sha8("assets/products/placeholder/pack.webp"),
    );
    expect(sha8("public/catalogue/placeholder/cutout-2f435697.webp")).toBe(
      sha8("assets/products/placeholder/cutout.webp"),
    );
  });

  it("is never touched by images:sync, which writes and deletes only under public/products", async () => {
    const catalogue = CatalogueJson.parse(
      JSON.parse(readFileSync(resolve(root, "data/products.json"), "utf8")),
    );
    const { copies } = await planImageSync(catalogue, root);
    expect(copies.every((c) => c.to.startsWith("public/products/"))).toBe(true);
    expect(readFileSync(resolve(root, "scripts/sync-product-images.ts"), "utf8")).not.toMatch(
      /public\/catalogue/,
    );
  });

  it("does not depend on any product's folder, so swapping a product's photo cannot break it", () => {
    for (const img of [got.images[0]!, got.cutout!])
      expect(img.src.startsWith("/products/")).toBe(false);
  });

  it("only that prefix and the two existing ones are valid image sources", () => {
    const ok = (src: string) =>
      ProductImage.safeParse({ src, width: 1, height: 1, alt: "x" }).success;
    expect(ok("/catalogue/placeholder/a3922f95.webp")).toBe(true);
    expect(ok("/catalogue/other/a3922f95.webp")).toBe(false);
    expect(ok("/catalogue/placeholder/../x.webp")).toBe(false);
    expect(ok("/catalogue/placeholder/a3922f95.png")).toBe(false);
    expect(ok("/products/some-slug/a3922f95.webp")).toBe(true);
    expect(ok("/media/products/some-slug/a3922f95.webp")).toBe(true);
  });
});
