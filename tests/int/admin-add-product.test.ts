import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PATCH as PATCH_ONE } from "@/app/api/admin/products/[slug]/route";
import { POST as UPLOAD } from "@/app/api/admin/products/[slug]/photos/route";
import { POST as CREATE } from "@/app/api/admin/products/route";
import { CATEGORY_LIST } from "@/server/catalogue/categories";
import { CATEGORIES_COLLECTION, PRODUCTS_COLLECTION } from "@/server/catalogue/collections";
import { getProductBySlug } from "@/server/catalogue/queries";
import type { Product } from "@/server/catalogue/schema";
import { seedCatalogue } from "@/server/catalogue/seed";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import "@/server/db/register-all.ts";
import { createMemoryFiles } from "@/server/providers/memory-files";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { catalogueDocs } from "../helpers/catalogue";
import { installClock } from "../helpers/clock";
import { TEST_ORIGIN, jsonReq } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { nextCache } from "../helpers/next-mocks";
import { png } from "../helpers/rx-fixtures";
import { seedStaff } from "../helpers/staff";

/** Adding a product from the admin (Task D12). */
const AUDIT = "audit_logs";
// A strength the seed does not list (Vildage-M 50/1000 is in the seed since the owner's list of 2026-12-17).
const SLUG = "vildage-m-50-850";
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
  await ensureIndexes(await getDb());
  await seedCatalogue(
    await getDb(),
    { categories: CATEGORY_LIST, products: catalogueDocs() },
    clock.now(),
  );
  admin = await seedStaff("admin");
});

const ctx = (slug: string) => ({ params: Promise.resolve({ slug }) });
const auditOf = async (action: string) =>
  (await getDb()).collection(AUDIT).find({ action }).toArray();
const productDoc = async (slug: string) =>
  (await getDb()).collection<Product>(PRODUCTS_COLLECTION).findOne({ slug });

async function uploadPhoto(slug = SLUG, kind = "photo"): Promise<string> {
  const req = new Request(new URL(`/api/admin/products/${slug}/photos?kind=${kind}`, TEST_ORIGIN), {
    method: "POST",
    headers: {
      origin: TEST_ORIGIN,
      cookie: admin.cookie,
      "x-real-ip": "203.0.113.10",
      "content-type": "application/octet-stream",
    },
    body: Buffer.from(await png(900, 600)),
  });
  const res = await UPLOAD(req, ctx(slug));
  expect(res.status).toBe(201);
  return (await res.json()).image.src;
}

const body = (images: string[], over: Record<string, unknown> = {}) => ({
  slug: SLUG,
  name: "Vildage-M 50/850",
  familySlug: "vildage-m",
  variantLabel: "50/850",
  category: "diabetology",
  composition: [
    { ingredient: "Vildagliptin", strength: "50 mg" },
    { ingredient: "Metformin Hydrochloride", strength: "850 mg" },
  ],
  dosageForm: "Tablet",
  packLabel: "Strip of 15 tablets",
  mrpPaise: 85000,
  schedule: "H",
  rxRequired: true,
  manufacturer: null,
  marketer: "Aarvion Pharmaceuticals",
  images,
  cutout: null,
  imageSource: "aarvion",
  ...over,
});
const create = (b: unknown, cookie = admin.cookie, origin: string | null = TEST_ORIGIN) =>
  CREATE(jsonReq("POST", "/api/admin/products", b, { cookie, origin }));

describe("POST /api/admin/products without a photo", () => {
  it("on the shared placeholder pack: the product gets the placeholder photo and cutout", async () => {
    const res = await create(body([], { imageSource: "placeholder" }));
    expect(res.status).toBe(201);
    const { product } = await res.json();
    expect(product).toMatchObject({
      slug: SLUG,
      active: false,
      imageSource: "placeholder",
      needsPhotoSwap: true,
    });
    const doc = (await productDoc(SLUG))!;
    expect(doc.images).toHaveLength(1);
    expect(doc.images[0]).toMatchObject({
      src: "/catalogue/placeholder/a3922f95.webp",
      alt: "Vildage-M 50/850 pack, photo 1 of 1",
    });
    expect(doc.cutout).toMatchObject({ alt: "Vildage-M 50/850 pack" });
    expect(await auditOf("product.create")).toHaveLength(1);
  });

  it("any other image source needs a photo (400 invalid_request), and so does a cutout with none", async () => {
    for (const over of [
      { imageSource: "aarvion" },
      { imageSource: "win2age" },
      {
        imageSource: "placeholder",
        cutout: "/media/products/vildage-m-50-1000/cutout-0a1b2c3d.webp",
      },
    ]) {
      const res = await create(body([], over));
      expect(res.status, JSON.stringify(over)).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
    }
    expect(await productDoc(SLUG)).toBeNull();
  });
});

describe("POST /api/admin/products", () => {
  it("creates an inactive product that is not public, and a PATCH to active makes it public", async () => {
    const src = await uploadPhoto();
    const before = await (
      await getDb()
    )
      .collection<Product>(PRODUCTS_COLLECTION)
      .find()
      .sort({ sortOrder: -1 })
      .limit(1)
      .next();
    const res = await create(body([src]));
    expect(res.status).toBe(201);
    const { product } = await res.json();
    expect(product).toMatchObject({
      slug: SLUG,
      active: false,
      mrpPaise: 85000,
      mrpSource: "admin",
      sellingPaise: 119000,
      imageSource: "aarvion",
      needsPhotoSwap: false,
    });
    const doc = (await productDoc(SLUG))!;
    expect(doc).toMatchObject({
      active: false,
      internalNotes: null,
      sortOrder: before!.sortOrder + 1,
      mrpSource: "admin",
      cutout: null,
      createdAt: clock.now(),
      updatedAt: clock.now(),
    });
    expect(doc.images).toEqual([
      { src, width: 900, height: 600, alt: "Vildage-M 50/850 pack, photo 1 of 1" },
    ]);
    expect(await getProductBySlug(SLUG)).toBeNull();
    const [row] = await auditOf("product.create");
    expect(row).toMatchObject({
      actor: { type: "user", userId: admin.user._id, role: "admin" },
      target: { type: "product", id: SLUG },
      meta: { slug: SLUG, category: "diabetology", mrpPaise: 85000, mrpSource: "admin" },
    });
    expect(JSON.stringify(row)).not.toContain("Vildage");
    expect(nextCache.revalidateTag.mock.calls).toEqual([["catalogue", { expire: 0 }]]);

    nextCache.revalidateTag.mockClear();
    const publish = await PATCH_ONE(
      jsonReq(
        "PATCH",
        `/api/admin/products/${SLUG}`,
        { expectedUpdatedAt: product.updatedAt, active: true },
        { cookie: admin.cookie },
      ),
      ctx(SLUG),
    );
    expect(publish.status).toBe(200);
    expect(nextCache.revalidateTag).toHaveBeenCalledTimes(1);
    expect((await getProductBySlug(SLUG))!.name).toBe("Vildage-M 50/850");
  });

  it("refuses a strip label it cannot count (400 pack_unreadable)", async () => {
    const res = await create(
      body([], { imageSource: "placeholder", packLabel: "Strip of fifteen tablets" }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "pack_unreadable" });
    expect(await productDoc(SLUG)).toBeNull();
  });

  it("stores a null MRP as the default 40400 with mrpSource default, and a cutout", async () => {
    const photo = await uploadPhoto();
    const cutout = await uploadPhoto(SLUG, "cutout");
    const res = await create(body([photo], { mrpPaise: null, cutout }));
    expect(res.status).toBe(201);
    const doc = (await productDoc(SLUG))!;
    expect(doc).toMatchObject({ mrpPaise: 40400, mrpSource: "default" });
    expect(doc.cutout).toMatchObject({ src: cutout, alt: "Vildage-M 50/850 pack" });
    expect((await auditOf("product.create"))[0]!.meta).toMatchObject({
      mrpPaise: 40400,
      mrpSource: "default",
    });
  });

  it("answers 409 slug_taken for an existing slug, and lets one of two at once win", async () => {
    const src = await uploadPhoto();
    expect((await create(body([src]))).status).toBe(201);
    const again = await create(body([src]));
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "slug_taken" });
    // An existing seed product's slug too.
    const seeded = await uploadPhoto("hyloage");
    expect((await create(body([seeded], { slug: "hyloage" }))).status).toBe(409);

    const other = "vildage-m-50-2000";
    const src2 = await uploadPhoto(other);
    const results = await Promise.all([
      create(body([src2], { slug: other })),
      create(body([src2], { slug: other })),
    ]);
    expect(results.map((r) => r.status).toSorted()).toEqual([201, 409]);
    expect(
      await (await getDb()).collection(PRODUCTS_COLLECTION).countDocuments({ slug: other }),
    ).toBe(1);
    expect(await auditOf("product.create")).toHaveLength(2);
  });

  it("refuses Schedule H and H1 without a prescription, and takes OTC and G without one", async () => {
    const src = await uploadPhoto();
    for (const schedule of ["H", "H1"]) {
      const res = await create(body([src], { schedule, rxRequired: false }));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "rx_rule" });
    }
    expect(await productDoc(SLUG)).toBeNull();
    expect((await create(body([src], { schedule: "OTC", rxRequired: false }))).status).toBe(201);
  });

  it("refuses photos that are missing or belong to another product", async () => {
    const other = await uploadPhoto("caftop");
    const missing = await create(body([`/media/products/${SLUG}/0a1b2c3d.webp`]));
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: "image_missing" });
    const wrong = await create(body([other]));
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toEqual({ error: "invalid_image" });
    expect(await productDoc(SLUG)).toBeNull();
    expect(await auditOf("product.create")).toHaveLength(0);
    expect(nextCache.revalidateTag).not.toHaveBeenCalled();
  });

  it("refuses copy that makes a banned claim, in any text field, and writes nothing", async () => {
    const src = await uploadPhoto();
    for (const over of [
      { name: "Sugar cure tablets" },
      { variantLabel: "100% pure" },
      { dosageForm: "Certified tablet" },
      { packLabel: "Best price strip" },
      { marketer: "Licensed Pharma" },
      { composition: [{ ingredient: "Vildagliptin", strength: "cures diabetes" }] },
    ]) {
      const res = await create(body([src], over));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "claims_not_allowed" });
    }
    expect(await productDoc(SLUG)).toBeNull();
    expect(await auditOf("product.create")).toHaveLength(0);
  });

  it("screens therapeutic wording and disguised text in the copy, the slug and the family slug", async () => {
    const src = await uploadPhoto();
    for (const over of [
      { name: "Reverses diabetes" },
      { name: "Hea\u0301ls the heart" },
      { packLabel: "Pre\u0327vents attack" },
      { dosageForm: "Tablet, no side effects" },
      { slug: "cure-sugar-50" },
      { familySlug: "heal-pro" },
      { slug: "reverse-sugar" },
    ]) {
      const res = await create(body([src], over));
      expect(res.status, JSON.stringify(over)).toBe(400);
      expect(await res.json()).toEqual({ error: "claims_not_allowed" });
    }
    expect(await auditOf("product.create")).toHaveLength(0);
  });

  it("refuses text with an invisible character before anything is written", async () => {
    const src = await uploadPhoto();
    for (const over of [
      { name: "Vildage\u200b M" },
      { variantLabel: "50\ufe0f/1000" },
      { marketer: "Aarvion\u3164 Pharma" },
      { manufacturer: "Maker\u00ad Ltd" },
      { composition: [{ ingredient: "Vildagliptin\u034f", strength: "50 mg" }] },
    ]) {
      const res = await create(body([src], over));
      expect(res.status, JSON.stringify(over)).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
    }
    expect(await productDoc(SLUG)).toBeNull();
  });

  it("does not screen a slug with the banned list: a slug may name a therapy area", async () => {
    const slug = "cardiology-pack-50";
    const src = await uploadPhoto(slug);
    const res = await create(body([src], { slug, familySlug: "cardiology-pack" }));
    expect(res.status).toBe(201);
  });

  it("gives two creates at once distinct documents and keeps sortOrder above every existing one", async () => {
    const a = await uploadPhoto("twin-a-50");
    const b = await uploadPhoto("twin-b-50");
    const max = (await (
      await getDb()
    )
      .collection<Product>(PRODUCTS_COLLECTION)
      .find()
      .sort({ sortOrder: -1 })
      .limit(1)
      .next())!.sortOrder;
    const results = await Promise.all([
      create(body([a], { slug: "twin-a-50", familySlug: "twin-a" })),
      create(body([b], { slug: "twin-b-50", familySlug: "twin-b" })),
    ]);
    expect(results.map((r) => r.status)).toEqual([201, 201]);
    for (const slug of ["twin-a-50", "twin-b-50"]) {
      expect((await productDoc(slug))!.sortOrder).toBeGreaterThan(max);
    }
  });

  it("answers 400 for a malformed, unknown or out-of-range field", async () => {
    const src = await uploadPhoto();
    for (const over of [
      { slug: "Bad_Slug" },
      { familySlug: "" },
      { category: "nope" },
      { schedule: "X" },
      { mrpPaise: 2099 },
      { mrpPaise: 10_000_001 },
      { mrpPaise: 850.5 },
      { variantLabel: "x".repeat(21) },
      { name: "" },
      { marketer: "" },
      { manufacturer: "x".repeat(121) },
      { composition: [] },
      { images: [] },
      { images: [src, src] },
      { images: ["/products/hyloage/0a1b2c3d.webp"] },
      { cutout: "https://x.example/y.webp" },
      { imageSource: "stock" },
      { active: true },
      { sortOrder: 0 },
    ]) {
      expect((await create(body([src], over))).status, JSON.stringify(over)).toBe(400);
    }
    expect(await productDoc(SLUG)).toBeNull();
  });

  it("refuses operations and pharmacist staff, anonymous callers and a missing Origin", async () => {
    const src = await uploadPhoto();
    const ops = await seedStaff("operations");
    const pharmacist = await seedStaff("pharmacist");
    expect((await create(body([src]), ops.cookie)).status).toBe(403);
    expect((await create(body([src]), pharmacist.cookie)).status).toBe(403);
    expect((await create(body([src]), "")).status).toBe(401);
    expect((await create(body([src]), admin.cookie, null)).status).toBe(403);
    expect(await productDoc(SLUG)).toBeNull();
  });
});
