import { beforeEach, describe, expect, it } from "vitest";
import { GET as MEDIA } from "@/app/media/products/[slug]/[file]/route";
import { processProductPhoto, storeProductPhoto } from "@/server/catalogue/photos";
import { getDeps, resetDepsForTests, setDepsForTests } from "@/server/deps";
import { createMemoryFiles } from "@/server/providers/memory-files";
import { getReq } from "../helpers/http";
import { jpegWithExif } from "../helpers/rx-fixtures";

/** The public media route for staff-uploaded product photos (Task D11). It touches no database. */
beforeEach(() => {
  resetDepsForTests();
  setDepsForTests({ files: createMemoryFiles() });
});

const mediaCtx = (slug: string, file: string) => ({ params: Promise.resolve({ slug, file }) });

async function stored(slug: string, kind: "photo" | "cutout" = "photo") {
  const photo = await processProductPhoto(await jpegWithExif(), kind);
  if ("error" in photo) throw new Error(photo.error);
  const { key } = await storeProductPhoto(getDeps().files, slug, photo, kind);
  return key;
}

describe("GET /media/products/[slug]/[file]", () => {
  it("serves a stored photo and a cutout with an immutable cache header and nosniff", async () => {
    for (const kind of ["photo", "cutout"] as const) {
      const key = await stored("hyloage", kind);
      const [, slug, file] = key.split("/") as [string, string, string];
      const res = await MEDIA(getReq(`/media/${key}`), mediaCtx(slug, file));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/webp");
      expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      // H16 m14: the Vercel CDN keeps a function response only on an explicit CDN directive.
      expect(res.headers.get("cdn-cache-control")).toBe("public, max-age=31536000, immutable");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      const hit = await getDeps().files.get(key);
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(hit!.body);
    }
  });

  it("answers 404 for a missing file, a bad name or a path trick, and never serves another prefix", async () => {
    await getDeps().files.put("rx/abc/0a1b2c3d.webp", new Uint8Array([1, 2, 3]), "image/webp");
    await getDeps().files.put("products/hyloage/notes.webp", new Uint8Array([1]), "image/webp");
    for (const [slug, file] of [
      ["hyloage", "0a1b2c3d.webp"],
      ["hyloage", "notes.webp"],
      ["hyloage", "../../rx/x"],
      ["hyloage", "..%2F..%2Frx%2Fabc%2F0a1b2c3d.webp"],
      ["..", "0a1b2c3d.webp"],
      ["../rx/abc", "0a1b2c3d.webp"],
      ["rx", "0a1b2c3d.webp"],
      ["Hyloage", "0a1b2c3d.webp"],
      ["hyloage", "0A1B2C3D.webp"],
      ["hyloage", "0a1b2c3d.webp/"],
      ["hyloage", "0a1b2c3d.png"],
    ] as const) {
      const res = await MEDIA(getReq("/media/x"), mediaCtx(slug, file));
      expect(res.status, `${slug}/${file}`).toBe(404);
      expect(res.headers.get("cache-control")).toContain("no-store");
    }
  });

  it("answers 404, not 500, for a stored object over the size cap", async () => {
    const big = new Uint8Array(4 * 1024 * 1024 + 1);
    await getDeps().files.put("products/hyloage/0a1b2c3d.webp", big, "image/webp");
    const res = await MEDIA(getReq("/media/x"), mediaCtx("hyloage", "0a1b2c3d.webp"));
    expect(res.status).toBe(404);
  });
});
