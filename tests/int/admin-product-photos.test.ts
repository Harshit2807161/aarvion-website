import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PUT as PUT_IMAGES } from "@/app/api/admin/products/[slug]/images/route";
import { POST as UPLOAD } from "@/app/api/admin/products/[slug]/photos/route";
import { GET as MEDIA } from "@/app/media/products/[slug]/[file]/route";
import { CATEGORY_LIST } from "@/server/catalogue/categories";
import { CATEGORIES_COLLECTION, PRODUCTS_COLLECTION } from "@/server/catalogue/collections";
import { getProductBySlug } from "@/server/catalogue/queries";
import type { Product } from "@/server/catalogue/schema";
import { seedCatalogue } from "@/server/catalogue/seed";
import { getDb } from "@/server/db/client";
import { getDeps, resetDepsForTests, setDepsForTests } from "@/server/deps";
import "@/server/db/register-all.ts";
import { runImageJob } from "@/server/images/queue";
import { createMemoryFiles } from "@/server/providers/memory-files";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { catalogueDocs } from "../helpers/catalogue";
import { installClock } from "../helpers/clock";
import { TEST_ORIGIN, getReq, jsonReq } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { nextCache } from "../helpers/next-mocks";
import { jpegWithExif, png } from "../helpers/rx-fixtures";
import { seedStaff } from "../helpers/staff";

// A pass-through spy: lets a test prove the decoder was (not) reached.
const processSpy = vi.hoisted(() => vi.fn());
vi.mock("@/server/catalogue/photos", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/catalogue/photos")>();
  processSpy.mockImplementation(actual.processProductPhoto);
  return { ...actual, processProductPhoto: processSpy };
});

/** Staff product photos and the public media route (Task D11). */
const AUDIT = "audit_logs";
const SEEDED_AT = "2026-11-17T00:00:00.000Z";
let clock: ReturnType<typeof installClock>;
let admin: Awaited<ReturnType<typeof seedStaff>>;

beforeAll(async () => {
  await startMemoryReplSet();
}, 120_000);
afterAll(async () => {
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  resetDepsForTests();
  processSpy.mockClear();
  setDepsForTests({ files: createMemoryFiles() });
  clock = installClock("2026-12-12T05:00:00Z");
  await clearCollections(
    PRODUCTS_COLLECTION,
    CATEGORIES_COLLECTION,
    USERS_COLLECTION,
    SESSIONS_COLLECTION,
    RATE_LIMITS_COLLECTION,
    AUDIT,
  );
  await seedCatalogue(
    await getDb(),
    { categories: CATEGORY_LIST, products: catalogueDocs() },
    clock.now(),
  );
  admin = await seedStaff("admin");
});

const ctx = (slug: string) => ({ params: Promise.resolve({ slug }) });
const mediaCtx = (slug: string, file: string) => ({ params: Promise.resolve({ slug, file }) });

function uploadReq(
  slug: string,
  bytes: Uint8Array,
  opts: {
    kind?: string | null;
    cookie?: string | null;
    origin?: string | null;
    length?: number;
  } = {},
) {
  const headers: Record<string, string> = {
    "x-real-ip": "203.0.113.10",
    "content-type": "application/octet-stream",
  };
  if (opts.origin !== null) headers.origin = opts.origin ?? TEST_ORIGIN;
  const cookie = opts.cookie === undefined ? admin.cookie : opts.cookie;
  if (cookie) headers.cookie = cookie;
  if (opts.length !== undefined) headers["content-length"] = String(opts.length);
  const query = opts.kind === null ? "" : `?kind=${opts.kind ?? "photo"}`;
  return new Request(new URL(`/api/admin/products/${slug}/photos${query}`, TEST_ORIGIN), {
    method: "POST",
    headers,
    body: Buffer.from(bytes),
  });
}
const upload = (slug: string, bytes: Uint8Array, opts: Parameters<typeof uploadReq>[2] = {}) =>
  UPLOAD(uploadReq(slug, bytes, opts), ctx(slug));
const putImages = (slug: string, body: unknown, cookie = admin.cookie) =>
  PUT_IMAGES(jsonReq("PUT", `/api/admin/products/${slug}/images`, body, { cookie }), ctx(slug));
const auditOf = async (action: string) =>
  (await getDb()).collection(AUDIT).find({ action }).toArray();
const productDoc = async (slug: string) =>
  (await getDb()).collection<Product>(PRODUCTS_COLLECTION).findOne({ slug });
const uploaded = async (slug: string, bytes: Uint8Array, kind = "photo") => {
  const res = await upload(slug, bytes, { kind });
  expect([200, 201]).toContain(res.status);
  return (await res.json()).image as { src: string; width: number; height: number };
};

describe("POST /api/admin/products/[slug]/photos", () => {
  it("answers a retryable 503 busy with Retry-After when the image queue is full, ", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const held = Array.from({ length: 5 }, () => runImageJob(() => gate));
    const res = await upload("busy-slug", await png(800, 800));
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("5");
    expect(await res.json()).toEqual({ error: "busy", retryAfterSec: 5 });
    release();
    await Promise.all(held);
    expect((await upload("busy-slug", await png(800, 800))).status).toBe(201);
  });

  it("re-encodes and stores the photo, answers 201 with its media path, and changes no product", async () => {
    const res = await upload("hyloage", await jpegWithExif(1200, 1600), { kind: "photo" });
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const { image } = await res.json();
    expect(image).toMatchObject({ width: 1600, height: 1200 });
    expect(image.src).toMatch(/^\/media\/products\/hyloage\/[0-9a-f]{8}\.webp$/);
    const stored = await getDeps().files.get(image.src.replace("/media/", ""));
    expect(stored!.contentType).toBe("image/webp");
    expect((await productDoc("hyloage"))!.updatedAt.toISOString()).toBe(SEEDED_AT);
    expect(await auditOf("product.photos")).toHaveLength(0);
    expect(nextCache.revalidateTag).not.toHaveBeenCalled();
  });

  it("answers 200 with the same path for the same photo again, and cutouts get a cutout- name", async () => {
    const bytes = await png(900, 600);
    const first = await upload("hyloage", bytes);
    const again = await upload("hyloage", bytes);
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect((await again.json()).image.src).toBe((await first.json()).image.src);
    const cutout = await upload("hyloage", bytes, { kind: "cutout" });
    expect((await cutout.json()).image.src).toMatch(
      /^\/media\/products\/hyloage\/cutout-[0-9a-f]{8}\.webp$/,
    );
  });

  it("accepts any valid slug, whether or not the product exists", async () => {
    const res = await upload("vildage-m-50-1000", await png(900, 600));
    expect(res.status).toBe(201);
    expect((await res.json()).image.src).toMatch(/^\/media\/products\/vildage-m-50-1000\//);
    expect((await upload("Bad_Slug", await png(900, 600))).status).toBe(400);
    expect((await upload("a--b", await png(900, 600))).status).toBe(400);
  });

  it("refuses 4 MiB + 1 byte with 413 before decoding, and an unknown kind with 400", async () => {
    const big = new Uint8Array(4_194_305);
    const declared = await upload("hyloage", big, { length: big.byteLength });
    expect(declared.status).toBe(413);
    expect(await declared.json()).toEqual({ error: "payload_too_large" });
    // Without a Content-Length the stream is still cut off at the cap.
    expect((await upload("hyloage", big)).status).toBe(413);
    // Both were refused by the body reader: the decoder never saw a byte. (A `too_large` from
    // `processProductPhoto` itself, the decode-time check, maps to the same 413; this pins that the
    // cap bites first.)
    expect(processSpy).not.toHaveBeenCalled();
    expect((await upload("hyloage", await png(900, 600), { kind: "banner" })).status).toBe(400);
  });

  it("requires an explicit kind: a missing one is a 400 and nothing is decoded", async () => {
    const res = await upload("hyloage", await png(900, 600), { kind: null });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_request" });
    expect(processSpy).not.toHaveBeenCalled();
  });

  it("maps unusable files to 4xx codes ", async () => {
    const html = new TextEncoder().encode("<!doctype html><script>alert(1)</script>");
    const r1 = await upload("hyloage", html);
    expect(r1.status).toBe(415);
    expect(await r1.json()).toEqual({ error: "unsupported_type" });
    const r2 = await upload("hyloage", await png(6000, 5000));
    expect(r2.status).toBe(400);
    expect(await r2.json()).toEqual({ error: "too_many_pixels" });
    expect((await upload("hyloage", new Uint8Array(0))).status).toBe(400);
  });

  it("refuses operations and pharmacist staff, customers, anonymous callers and a missing Origin", async () => {
    const ops = await seedStaff("operations");
    const pharmacist = await seedStaff("pharmacist");
    const bytes = await png(900, 600);
    expect((await upload("hyloage", bytes, { cookie: ops.cookie })).status).toBe(403);
    expect((await upload("hyloage", bytes, { cookie: pharmacist.cookie })).status).toBe(403);
    expect((await upload("hyloage", bytes, { cookie: null })).status).toBe(401);
    expect((await upload("hyloage", bytes, { origin: null })).status).toBe(403);
    expect((await upload("hyloage", bytes, { origin: "https://evil.example" })).status).toBe(403);
  });
});

describe("PUT /api/admin/products/[slug]/images", () => {
  it("sets the photos: the product leaves needsPhotoSwap, one audit row, one revalidation", async () => {
    const image = await uploaded("hyloage", await jpegWithExif());
    const res = await putImages("hyloage", {
      expectedUpdatedAt: SEEDED_AT,
      images: [image.src],
      cutout: null,
      imageSource: "aarvion",
    });
    expect(res.status).toBe(200);
    const { product } = await res.json();
    expect(product).toMatchObject({
      slug: "hyloage",
      imageSource: "aarvion",
      needsPhotoSwap: false,
    });
    expect(product.updatedAt).toBe(clock.now().toISOString());
    const doc = (await productDoc("hyloage"))!;
    expect(doc.cutout).toBeNull();
    expect(doc.images).toEqual([{ ...image, alt: `${doc.name} pack, photo 1 of 1` }]);
    const rows = await auditOf("product.photos");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor: { type: "user", userId: admin.user._id, role: "admin" },
      target: { type: "product", id: "hyloage" },
      meta: { slug: "hyloage", count: 1, cutout: false, imageSource: "aarvion" },
    });
    expect(JSON.stringify(rows[0])).not.toContain(image.src);
    expect(nextCache.revalidateTag.mock.calls).toEqual([["catalogue", { expire: 0 }]]);
    const { products } = await (
      await (
        await import("@/app/api/admin/products/route")
      ).GET(getReq("/api/admin/products?needsPhotoSwap=1", { cookie: admin.cookie }))
    ).json();
    expect(products.map((p: { slug: string }) => p.slug)).not.toContain("hyloage");
    expect((await getProductBySlug("hyloage"))!.images[0]!.src).toBe(image.src);
  });

  it("sets several photos and a cutout with their alt text", async () => {
    const a = await uploaded("hyloage", await png(900, 600));
    const b = await uploaded("hyloage", await png(800, 800));
    const c = await uploaded("hyloage", await png(700, 500), "cutout");
    const res = await putImages("hyloage", {
      expectedUpdatedAt: SEEDED_AT,
      images: [a.src, b.src],
      cutout: c.src,
      imageSource: "unbranded",
    });
    expect(res.status).toBe(200);
    const doc = (await productDoc("hyloage"))!;
    expect(doc.images.map((i) => i.alt)).toEqual([
      `${doc.name} pack, photo 1 of 2`,
      `${doc.name} pack, photo 2 of 2`,
    ]);
    expect(doc.cutout).toEqual({ ...c, alt: `${doc.name} pack` });
    expect(doc.imageSource).toBe("unbranded");
    expect((await auditOf("product.photos"))[0]!.meta).toEqual({
      slug: "hyloage",
      count: 2,
      cutout: true,
      imageSource: "unbranded",
    });
  });

  it("refuses a src of another product, one never uploaded, or not a media path", async () => {
    const other = await uploaded("caftop", await png(900, 600));
    const body = (images: string[]) => ({
      expectedUpdatedAt: SEEDED_AT,
      images,
      cutout: null,
      imageSource: "aarvion",
    });
    const wrongSlug = await putImages("hyloage", body([other.src]));
    expect(wrongSlug.status).toBe(400);
    expect(await wrongSlug.json()).toEqual({ error: "invalid_image" });
    const missing = await putImages("hyloage", body(["/media/products/hyloage/0a1b2c3d.webp"]));
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: "image_missing" });
    const missingCutout = await putImages("hyloage", {
      ...body([(await uploaded("hyloage", await png(900, 600))).src]),
      cutout: "/media/products/hyloage/cutout-0a1b2c3d.webp",
    });
    expect(await missingCutout.json()).toEqual({ error: "image_missing" });
    // A cutout among the photos, or a photo as the cutout, is refused even when both exist.
    const photo = await uploaded("hyloage", await png(900, 600));
    const cut = await uploaded("hyloage", await png(700, 500), "cutout");
    expect(await (await putImages("hyloage", body([cut.src]))).json()).toEqual({
      error: "invalid_image",
    });
    expect(
      await (await putImages("hyloage", { ...body([photo.src]), cutout: photo.src })).json(),
    ).toEqual({ error: "invalid_image" });
    for (const src of [
      "/products/hyloage/0a1b2c3d.webp",
      "https://x.example/y.webp",
      "/media/rx/u/x.webp",
    ]) {
      expect((await putImages("hyloage", body([src]))).status).toBe(400);
    }
    expect((await productDoc("hyloage"))!.updatedAt.toISOString()).toBe(SEEDED_AT);
    expect(await auditOf("product.photos")).toHaveLength(0);
    expect(nextCache.revalidateTag).not.toHaveBeenCalled();
  });

  it("refuses 0 or 7 photos, repeats, unknown fields, a stale screen and an unknown product", async () => {
    const image = await uploaded("hyloage", await png(900, 600));
    const base = {
      expectedUpdatedAt: SEEDED_AT,
      images: [image.src],
      cutout: null,
      imageSource: "aarvion",
    };
    for (const body of [
      { ...base, images: [] },
      { ...base, images: Array(7).fill(image.src) },
      { ...base, images: [image.src, image.src] },
      { ...base, alt: "Pack" },
      { ...base, imageSource: "stock" },
      { ...base, expectedUpdatedAt: "yesterday" },
    ]) {
      expect((await putImages("hyloage", body)).status).toBe(400);
    }
    expect((await putImages("hyloage", base)).status).toBe(200);
    const stale = await putImages("hyloage", base);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: "stale" });
    expect((await putImages("nope", base)).status).toBe(404);
    expect((await putImages("Bad_Slug", base)).status).toBe(400);
    expect(await auditOf("product.photos")).toHaveLength(1);
  });

  it("refuses operations staff", async () => {
    const ops = await seedStaff("operations");
    const image = await uploaded("hyloage", await png(900, 600));
    const res = await putImages(
      "hyloage",
      { expectedUpdatedAt: SEEDED_AT, images: [image.src], cutout: null, imageSource: "aarvion" },
      ops.cookie,
    );
    expect(res.status).toBe(403);
  });
});

describe("the media route after an upload", () => {
  it("serves the uploaded file with the immutable header", async () => {
    const image = await uploaded("hyloage", await jpegWithExif());
    const file = image.src.split("/").pop()!;
    const res = await MEDIA(getReq(image.src), mediaCtx("hyloage", file));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    const stored = await getDeps().files.get(`products/hyloage/${file}`);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(stored!.body);
  });
});
