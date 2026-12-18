import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CatalogueJson } from "../src/server/catalogue/schema.ts";
import sharp from "sharp";
import { PLACEHOLDER_CUTOUT, PLACEHOLDER_PHOTO, planImageSync } from "./sync-product-images.ts";

const root = process.cwd();
const catalogue = CatalogueJson.parse(
  JSON.parse(readFileSync(resolve(root, "data/products.json"), "utf8")),
);
const committed = JSON.parse(
  readFileSync(resolve(root, "data/product-images.json"), "utf8"),
);

describe("planImageSync", () => {
  it("matches the committed manifest (run pnpm images:sync after changing a photo)", async () => {
    const { manifest } = await planImageSync(catalogue, root);
    expect(manifest).toEqual(committed);
  });

  it("has every target file on disk", async () => {
    const { copies } = await planImageSync(catalogue, root);
    expect(copies.length).toBeGreaterThan(0);
    for (const c of copies) expect(existsSync(resolve(root, c.to)), c.to).toBe(true);
  });

  it("hashes names, counts photos and records dimensions", async () => {
    const { manifest } = await planImageSync(catalogue, root);
    expect(manifest["sacuwin-50"]!.photos).toHaveLength(3);
    expect(manifest["mucohelp"]!.photos).toHaveLength(1);
    // The owner's pack photos (2026-12-17) are 1500 × 1500; the older back panels 1000 × 1000.
    expect(manifest["sacuwin-50"]!.photos[0]).toMatchObject({ width: 1500, height: 1500 });
    expect(manifest["sacuwin-50"]!.photos[1]).toMatchObject({ width: 1000, height: 1000 });
    for (const [slug, entry] of Object.entries(manifest)) {
      for (const p of entry.photos) {
        expect(p.src).toMatch(new RegExp(`^/products/${slug}/[0-9a-f]{8}\\.webp$`));
      }
      expect(entry.cutout?.src).toMatch(
        new RegExp(`^/products/${slug}/cutout-[0-9a-f]{8}\\.webp$`),
      );
    }
  });

  it("keeps products.json order and the exact repo-relative source string in from", async () => {
    const { manifest } = await planImageSync(catalogue, root);
    for (const p of catalogue.products) {
      expect(manifest[p.slug]!.photos.map((x) => x.from)).toEqual(p.images);
      expect(manifest[p.slug]!.cutout?.from).toBe(
        p.heroImage === PLACEHOLDER_PHOTO
          ? PLACEHOLDER_CUTOUT
          : `assets/products/cutout/${p.slug}.webp`,
      );
    }
  });

  it("gives a product on the shared placeholder photo the shared placeholder cutout", async () => {
    const base = catalogue.products.find((p) => p.slug === "sacuwin-50")!;
    const waiting = {
      ...base,
      slug: "waiting-for-photo",
      images: [PLACEHOLDER_PHOTO],
      heroImage: PLACEHOLDER_PHOTO,
      imageSource: "placeholder" as const,
    };
    const { manifest, copies } = await planImageSync({ ...catalogue, products: [waiting] }, root);
    expect(manifest["waiting-for-photo"]!.photos).toEqual([
      expect.objectContaining({ from: PLACEHOLDER_PHOTO, width: 1500, height: 1500 }),
    ]);
    expect(manifest["waiting-for-photo"]!.cutout).toMatchObject({
      from: PLACEHOLDER_CUTOUT,
      src: expect.stringMatching(/^\/products\/waiting-for-photo\/cutout-[0-9a-f]{8}\.webp$/),
    });
    // Each product gets its own copy, under its own folder.
    expect(copies.every((c) => c.to.startsWith("public/products/waiting-for-photo/"))).toBe(true);
  });

  it("keeps the placeholder pack the size of a pack photo, and its cutout transparent", async () => {
    const pack = await sharp(resolve(root, PLACEHOLDER_PHOTO)).metadata();
    expect([pack.format, pack.width, pack.height, pack.hasAlpha]).toEqual(["webp", 1500, 1500, false]);
    const cutout = await sharp(resolve(root, PLACEHOLDER_CUTOUT)).metadata();
    expect([cutout.format, cutout.hasAlpha]).toEqual(["webp", true]);
  });
});
