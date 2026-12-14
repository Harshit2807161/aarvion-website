import { describe, expect, it } from "vitest";
import {
  PRODUCT_PHOTO_FILE,
  assertSafeKey,
  isProductPhotoKey,
  mediaSrcFor,
  productPhotoKey,
} from "./file-keys.ts";

describe("product photo keys", () => {
  it("builds products/<slug>/<sha8>.webp and the cutout- variant, both safe keys", () => {
    expect(productPhotoKey("hyloage", "0a1b2c3d", "photo")).toBe("products/hyloage/0a1b2c3d.webp");
    expect(productPhotoKey("hyloage", "0a1b2c3d", "cutout")).toBe(
      "products/hyloage/cutout-0a1b2c3d.webp",
    );
    for (const kind of ["photo", "cutout"] as const) {
      expect(() =>
        assertSafeKey(productPhotoKey("vildage-m-50-1000", "ffffffff", kind)),
      ).not.toThrow();
    }
  });

  it("maps a key to its public /media/ path", () => {
    expect(mediaSrcFor("products/hyloage/0a1b2c3d.webp")).toBe(
      "/media/products/hyloage/0a1b2c3d.webp",
    );
  });

  it("recognises only product photo keys", () => {
    expect(isProductPhotoKey("products/hyloage/0a1b2c3d.webp")).toBe(true);
    expect(isProductPhotoKey("products/hyloage/cutout-0a1b2c3d.webp")).toBe(true);
    for (const k of [
      "rx/abc/def.webp",
      "rx-staging/u/a",
      "products/hyloage/0A1B2C3D.webp",
      "products/hyloage/0a1b2c3.webp",
      "products/hyloage/0a1b2c3d.png",
      "products/Hyloage/0a1b2c3d.webp",
      "products/hyloage/x/0a1b2c3d.webp",
      "products/../rx/0a1b2c3d.webp",
    ]) {
      expect(isProductPhotoKey(k), k).toBe(false);
    }
  });

  it("exposes the file-name rule the media route checks", () => {
    expect(PRODUCT_PHOTO_FILE.test("cutout-0a1b2c3d.webp")).toBe(true);
    expect(PRODUCT_PHOTO_FILE.test("../../rx/x")).toBe(false);
  });
});
