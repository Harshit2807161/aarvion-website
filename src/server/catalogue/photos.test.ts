import { createHash } from "node:crypto";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  animatedWebp,
  htmlAsJpgName,
  jpegWithExif,
  pixelBombPng,
  png,
} from "../../../tests/helpers/rx-fixtures";
import { PRODUCT_PHOTO_MAX_BYTES, processProductPhoto } from "./photos.ts";

const meta = (b: Uint8Array) => sharp(Buffer.from(b)).metadata();
const ok = async (bytes: Uint8Array, kind: "photo" | "cutout" = "photo") => {
  const r = await processProductPhoto(bytes, kind);
  if ("error" in r) throw new Error(r.error);
  return r;
};

describe("processProductPhoto", () => {
  it("re-encodes a JPEG to WebP, applies the EXIF rotation and drops all metadata", async () => {
    const r = await ok(await jpegWithExif(1200, 1600));
    expect([r.width, r.height]).toEqual([1600, 1200]);
    const m = await meta(r.webp);
    expect(m.format).toBe("webp");
    expect([m.width, m.height]).toEqual([1600, 1200]);
    expect(m.exif).toBeUndefined();
    expect(m.icc).toBeUndefined();
    expect(m.xmp).toBeUndefined();
    expect(r.sha8).toBe(createHash("sha256").update(r.webp).digest("hex").slice(0, 8));
  });

  it("shrinks the longest side to 1600 and never enlarges", async () => {
    const big = await ok(await png(3200, 2400));
    expect([big.width, big.height]).toEqual([1600, 1200]);
    const small = await ok(await png(900, 600));
    expect([small.width, small.height]).toEqual([900, 600]);
    // A real sharp resize of a 7.7 MP image: 5.6–6.5 s under a loaded machine (#478), like
    // file-check.test.ts's heavy tests. A per-test bound, never a global raise (testing.md).
  }, 20_000);

  it("refuses more than 25 million pixels without decoding them", async () => {
    expect(await processProductPhoto(await png(6000, 5000), "photo")).toEqual({
      error: "too_many_pixels",
    });
    expect(await processProductPhoto(pixelBombPng(20_000), "photo")).toEqual({
      error: "too_many_pixels",
    });
  }, 20_000);

  it("refuses an animated WebP, HTML named .jpg, an empty body and a corrupt image", async () => {
    expect(await processProductPhoto(await animatedWebp(), "photo")).toEqual({
      error: "animated",
    });
    expect(await processProductPhoto(htmlAsJpgName(), "photo")).toEqual({
      error: "unsupported_type",
    });
    expect(await processProductPhoto(new Uint8Array(0), "photo")).toEqual({
      error: "unsupported_type",
    });
    const truncated = (await png(800, 800)).slice(0, 60);
    expect(await processProductPhoto(truncated, "photo")).toEqual({ error: "corrupt" });
  });

  it("refuses an input over 4 MiB", async () => {
    const big = new Uint8Array(PRODUCT_PHOTO_MAX_BYTES + 1);
    big.set([0xff, 0xd8, 0xff]);
    expect(await processProductPhoto(big, "photo")).toEqual({ error: "too_large" });
  });

  it("gives the same sha8 for the same input twice, and another for another image", async () => {
    const a = await ok(await jpegWithExif());
    const b = await ok(await jpegWithExif());
    expect(a.sha8).toBe(b.sha8);
    expect(a.sha8).toMatch(/^[0-9a-f]{8}$/);
    expect((await ok(await png(900, 600))).sha8).not.toBe(a.sha8);
  });

  it("keeps the alpha of a cutout and flattens a photo onto white", async () => {
    const clear = await sharp({
      create: { width: 400, height: 300, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    const cutout = await ok(clear, "cutout");
    expect((await meta(cutout.webp)).hasAlpha).toBe(true);
    const photo = await ok(clear, "photo");
    expect((await meta(photo.webp)).hasAlpha).toBe(false);
    const { data } = await sharp(Buffer.from(photo.webp))
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect([...data.subarray(0, 3)]).toEqual([255, 255, 255]);
  });
});
