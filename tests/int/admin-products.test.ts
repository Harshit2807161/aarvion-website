import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as LIST_CATEGORIES } from "@/app/api/admin/categories/route";
import { PATCH as PATCH_CATEGORY } from "@/app/api/admin/categories/[slug]/route";
import { GET as LIST } from "@/app/api/admin/products/route";
import { GET as GET_ONE, PATCH as PATCH_ONE } from "@/app/api/admin/products/[slug]/route";
import { CATEGORY_LIST } from "@/server/catalogue/categories";
import { CATEGORIES_COLLECTION, PRODUCTS_COLLECTION } from "@/server/catalogue/collections";
import { getProductBySlug } from "@/server/catalogue/queries";
import type { Category, Product } from "@/server/catalogue/schema";
import { seedCatalogue } from "@/server/catalogue/seed";
import { getDb } from "@/server/db/client";
import { resetDepsForTests } from "@/server/deps";
import "@/server/db/register-all.ts";
import { ORDERS_COLLECTION } from "@/server/orders/orders";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { catalogueDocs } from "../helpers/catalogue";
import { installClock } from "../helpers/clock";
import { getReq, jsonReq } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { nextCache } from "../helpers/next-mocks";
import { seedOrder } from "../helpers/orders";
import { seedStaff } from "../helpers/staff";

/** Staff product and category edits (Task D10). */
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
  clock = installClock("2026-12-12T05:00:00Z");
  await clearCollections(
    PRODUCTS_COLLECTION,
    CATEGORIES_COLLECTION,
    ORDERS_COLLECTION,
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
const patch = (
  slug: string,
  body: unknown,
  opts: { cookie?: string; origin?: string | null } = {},
) =>
  PATCH_ONE(
    jsonReq("PATCH", `/api/admin/products/${slug}`, body, {
      cookie: opts.cookie ?? admin.cookie,
      ...(opts.origin !== undefined ? { origin: opts.origin } : {}),
    }),
    ctx(slug),
  );
const patchCategory = (slug: string, body: unknown, cookie = admin.cookie) =>
  PATCH_CATEGORY(jsonReq("PATCH", `/api/admin/categories/${slug}`, body, { cookie }), ctx(slug));
const list = (query = "", cookie = admin.cookie) =>
  LIST(getReq(`/api/admin/products${query}`, { cookie }));
const auditOf = async (action: string) =>
  (await getDb()).collection(AUDIT).find({ action }).toArray();
const productDoc = async (slug: string) =>
  (await getDb()).collection<Product>(PRODUCTS_COLLECTION).findOne({ slug });

describe("GET /api/admin/categories", () => {
  it("lists every category with its status, in shelf order, and nothing else", async () => {
    const res = await LIST_CATEGORIES(getReq("/api/admin/categories", { cookie: admin.cookie }));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const { categories } = await res.json();
    expect(categories).toEqual(CATEGORY_LIST);
    expect(categories.map((c: { slug: string }) => c.slug)).toHaveLength(8);
  });

  it("is for admins: operations staff and visitors are refused", async () => {
    const ops = await seedStaff("operations");
    expect(
      (await LIST_CATEGORIES(getReq("/api/admin/categories", { cookie: ops.cookie }))).status,
    ).toBe(403);
    expect((await LIST_CATEGORIES(getReq("/api/admin/categories"))).status).toBe(401);
  });
});

describe("GET /api/admin/products", () => {
  it("lists every product with price, source and the photo-swap flag", async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const { products } = await res.json();
    expect(products).toHaveLength(52);
    const row = products.find((p: { slug: string }) => p.slug === "bemptor-r40");
    expect(row).toMatchObject({
      slug: "bemptor-r40",
      category: "cardiology",
      mrpPaise: 65000,
      sellingPaise: 136500,
      imageSource: "aarvion",
      needsPhotoSwap: false,
      active: true,
      updatedAt: SEEDED_AT,
    });
    expect(row.thumb.src).toMatch(/^\/products\/bemptor-r40\//);
    // The list shows the composition and the form, so the edit form needs no second read.
    expect(row.composition.length).toBeGreaterThan(0);
    expect(row.composition[0]).toEqual({
      ingredient: expect.any(String),
      strength: expect.any(String),
    });
    expect(typeof row.dosageForm).toBe("string");
  });

  it("needsPhotoSwap=1 lists exactly the products whose photos are not Aarvion's", async () => {
    const { products } = await (await list("?needsPhotoSwap=1")).json();
    const rows = products as { slug: string; imageSource: string }[];
    // Bemptor-180 (Win2Age, inactive) and the 21 on the placeholder pack.
    expect(rows).toHaveLength(22);
    expect(
      rows
        .filter((p) => p.imageSource !== "placeholder")
        .map((p) => p.slug)
        .toSorted(),
    ).toEqual(["bemptor-180"]);
    expect(rows.filter((p) => p.imageSource === "placeholder")).toHaveLength(21);
    expect(rows.some((p) => p.slug.startsWith("sacuwin"))).toBe(false);
  });

  it("filters by category and by active, and includes inactive products", async () => {
    const eye = await (await list("?category=ophthalmology")).json();
    expect(eye.products.map((p: { slug: string }) => p.slug).toSorted()).toEqual(
      ["caftop", "hyloage", "hyloage-pg", "oloage-kt", "sysnet-ultra"].toSorted(),
    );
    await patch("caftop", { expectedUpdatedAt: SEEDED_AT, active: false });
    const inactive = await (await list("?active=0")).json();
    expect(inactive.products.map((p: { slug: string }) => p.slug).toSorted()).toEqual([
      "bemptor-180",
      "caftop",
    ]);
    expect((await (await list("?active=1")).json()).products).toHaveLength(50);
    expect((await (await list()).json()).products).toHaveLength(52);
  });

  it("answers a malformed filter with 400", async () => {
    expect((await list("?category=nope")).status).toBe(400);
    expect((await list("?active=maybe")).status).toBe(400);
    expect((await list("?needsPhotoSwap=2")).status).toBe(400);
  });
});

describe("GET /api/admin/products/[slug]", () => {
  it("answers the row with the editable copy, 404 for an unknown slug, 400 for a bad one", async () => {
    const res = await GET_ONE(
      getReq("/api/admin/products/bemptor-r40", { cookie: admin.cookie }),
      ctx("bemptor-r40"),
    );
    expect(res.status).toBe(200);
    const { product } = await res.json();
    expect(product).toMatchObject({ slug: "bemptor-r40", mrpPaise: 65000, updatedAt: SEEDED_AT });
    expect(product.composition.length).toBeGreaterThan(0);
    expect(typeof product.dosageForm).toBe("string");
    // The photo editor needs the cutout too (null when the product has none).
    expect(product).toHaveProperty("cutout");
    expect(product.images.length).toBeGreaterThan(0);
    expect(
      (await GET_ONE(getReq("/api/admin/products/nope", { cookie: admin.cookie }), ctx("nope")))
        .status,
    ).toBe(404);
    expect(
      (
        await GET_ONE(
          getReq("/api/admin/products/Bad_Slug", { cookie: admin.cookie }),
          ctx("Bad_Slug"),
        )
      ).status,
    ).toBe(400);
  });
});

describe("PATCH /api/admin/products/[slug]", () => {
  it("changes an MRP: source admin, price 30% off the pack, audit with from/to, one revalidation", async () => {
    const res = await patch("bemptor-r40", { expectedUpdatedAt: SEEDED_AT, mrpPaise: 67000 });
    expect(res.status).toBe(200);
    const { product } = await res.json();
    expect(product).toMatchObject({ mrpPaise: 67000, mrpSource: "admin", sellingPaise: 140700 });
    expect(product.updatedAt).toBe(clock.now().toISOString());
    expect((await productDoc("bemptor-r40"))!.mrpSource).toBe("admin");
    const rows = await auditOf("product.update");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor: { type: "user", userId: admin.user._id, role: "admin" },
      target: { type: "product", id: "bemptor-r40" },
      meta: { slug: "bemptor-r40", fields: "mrpPaise", mrpFrom: 65000, mrpTo: 67000 },
    });
    // Two arguments: `expire: 0` serves no stale page.
    expect(nextCache.revalidateTag.mock.calls).toEqual([["catalogue", { expire: 0 }]]);
  });

  it("asks for confirmation on a change over 25%, then accepts it with the flag", async () => {
    const body = { expectedUpdatedAt: SEEDED_AT, mrpPaise: 90000 };
    const res = await patch("bemptor-r40", body);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "confirm_required" });
    expect((await productDoc("bemptor-r40"))!.mrpPaise).toBe(65000);
    expect(await auditOf("product.update")).toHaveLength(0);
    expect(nextCache.revalidateTag).not.toHaveBeenCalled();

    const ok = await patch("bemptor-r40", { ...body, confirmLargeMrpChange: true });
    expect(ok.status).toBe(200);
    expect((await productDoc("bemptor-r40"))!.mrpPaise).toBe(90000);
    expect(nextCache.revalidateTag).toHaveBeenCalledTimes(1);
  });

  it("does not ask for confirmation at exactly 25%", async () => {
    // 65000 * 1.25 = 81250
    const res = await patch("bemptor-r40", { expectedUpdatedAt: SEEDED_AT, mrpPaise: 81250 });
    expect(res.status).toBe(200);
  });

  it("refuses an MRP below ₹21 or above ₹1,00,000 with 400 and writes nothing", async () => {
    for (const mrpPaise of [2099, 10_000_001, 650.5, "67000"]) {
      const res = await patch("bemptor-r40", { expectedUpdatedAt: SEEDED_AT, mrpPaise });
      expect(res.status).toBe(400);
    }
    // 2100 is allowed but is a >25% change: it asks for confirmation instead of a 400.
    const low = await patch("bemptor-r40", { expectedUpdatedAt: SEEDED_AT, mrpPaise: 2100 });
    expect(low.status).toBe(409);
    expect(await low.json()).toEqual({ error: "confirm_required" });
    expect(await auditOf("product.update")).toHaveLength(0);
    expect(nextCache.revalidateTag).not.toHaveBeenCalled();
  });

  it("answers a stale expectedUpdatedAt with 409 stale and writes nothing", async () => {
    const first = await patch("bemptor-r40", { expectedUpdatedAt: SEEDED_AT, mrpPaise: 67000 });
    expect(first.status).toBe(200);
    nextCache.revalidateTag.mockClear();
    const second = await patch("bemptor-r40", { expectedUpdatedAt: SEEDED_AT, name: "Other" });
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: "stale" });
    expect((await productDoc("bemptor-r40"))!.name).not.toBe("Other");
    expect(await auditOf("product.update")).toHaveLength(1);
    expect(nextCache.revalidateTag).not.toHaveBeenCalled();
  });

  it("lets only one of two edits from the same screen win", async () => {
    const results = await Promise.all([
      patch("caftop", { expectedUpdatedAt: SEEDED_AT, name: "Caftop A" }),
      patch("caftop", { expectedUpdatedAt: SEEDED_AT, name: "Caftop B" }),
    ]);
    expect(results.map((r) => r.status).toSorted()).toEqual([200, 409]);
    expect(await auditOf("product.update")).toHaveLength(1);
  });

  it("hides a product from the public read once it is made inactive, after one revalidation", async () => {
    expect(await getProductBySlug("caftop")).not.toBeNull();
    const res = await patch("caftop", { expectedUpdatedAt: SEEDED_AT, active: false });
    expect(res.status).toBe(200);
    expect(await getProductBySlug("caftop")).toBeNull();
    expect(nextCache.revalidateTag.mock.calls).toEqual([["catalogue", { expire: 0 }]]);
    const rows = await auditOf("product.update");
    // The new value rides along, so the trail can say hidden, not only that visibility changed (V3 m3).
    expect(rows[0]!.meta).toEqual({ slug: "caftop", fields: "active", active: false });
  });

  it("edits copy fields and lists them by name in the audit row, with only the pack label in words", async () => {
    const res = await patch("bemptor-r40", {
      expectedUpdatedAt: SEEDED_AT,
      name: "Bemptor R40 tablets",
      packLabel: "Strip of 14 tablets",
      dosageForm: "Tablet",
      composition: [{ ingredient: "Example ingredient", strength: "40 mg" }],
      category: "diabetology",
      confirmLargeMrpChange: true,
    });
    expect(res.status).toBe(200);
    const doc = (await productDoc("bemptor-r40"))!;
    expect(doc).toMatchObject({
      name: "Bemptor R40 tablets",
      packLabel: "Strip of 14 tablets",
      dosageForm: "Tablet",
      category: "diabetology",
      mrpPaise: 65000,
      mrpSource: "price-list",
    });
    const [row] = await auditOf("product.update");
    expect(row!.meta).toEqual({
      slug: "bemptor-r40",
      fields: "name,composition,dosageForm,packLabel,category",
      packFrom: "Strip of 10 tablets",
      packTo: "Strip of 14 tablets",
    });
    expect(JSON.stringify(row)).not.toContain("Bemptor R40 tablets");
  });

  it("answers 409 no_change when nothing differs, and 400 for unknown or oversized fields", async () => {
    const same = await patch("bemptor-r40", { expectedUpdatedAt: SEEDED_AT, mrpPaise: 65000 });
    expect(same.status).toBe(409);
    expect(await same.json()).toEqual({ error: "no_change" });
    expect((await patch("bemptor-r40", { expectedUpdatedAt: SEEDED_AT })).status).toBe(409);
    for (const body of [
      { expectedUpdatedAt: SEEDED_AT, sortOrder: 3 },
      { expectedUpdatedAt: SEEDED_AT, name: "" },
      { expectedUpdatedAt: SEEDED_AT, name: "x".repeat(81) },
      { expectedUpdatedAt: SEEDED_AT, composition: [] },
      { expectedUpdatedAt: SEEDED_AT, category: "nope" },
      { name: "No token" },
      { expectedUpdatedAt: "yesterday", name: "Bad token" },
    ]) {
      expect((await patch("bemptor-r40", body)).status).toBe(400);
    }
    expect(await auditOf("product.update")).toHaveLength(0);
    expect(nextCache.revalidateTag).not.toHaveBeenCalled();
  });

  it("refuses copy that makes a therapeutic or other banned claim, and writes nothing", async () => {
    for (const body of [
      { name: "Heart cure tablets" },
      { packLabel: "Best price strip" },
      { dosageForm: "Certified tablet" },
      { composition: [{ ingredient: "Example", strength: "100% effective" }] },
    ]) {
      const res = await patch("bemptor-r40", { expectedUpdatedAt: SEEDED_AT, ...body });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "claims_not_allowed" });
    }
    expect((await productDoc("bemptor-r40"))!.updatedAt.toISOString()).toBe(SEEDED_AT);
    expect(await auditOf("product.update")).toHaveLength(0);
    expect(nextCache.revalidateTag).not.toHaveBeenCalled();
    // An edit that leaves banned words in untouched fields is not screened for them.
    expect(
      (await patch("bemptor-r40", { expectedUpdatedAt: SEEDED_AT, mrpPaise: 67000 })).status,
    ).toBe(200);
  });

  it("screens therapeutic wording, including text disguised with invisible characters", async () => {
    for (const body of [
      { name: "Reverses diabetes" },
      { name: "Hea\u0301ls the heart" },
      { packLabel: "Pre\u0327vents heart attack" },
      { dosageForm: "Tablet, no side effects" },
      { composition: [{ ingredient: "Metformin", strength: "Permanent relief" }] },
    ]) {
      const res = await patch("bemptor-r40", { expectedUpdatedAt: SEEDED_AT, ...body });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await res.json()).toEqual({ error: "claims_not_allowed" });
    }
    expect(await auditOf("product.update")).toHaveLength(0);
  });

  it("refuses text with an invisible character (400 invalid_request) and writes nothing", async () => {
    for (const body of [
      { name: "Hea\u200bls the heart" },
      { name: "Pre\u00advents" },
      { packLabel: "Strip\ufe0f of 10" },
      { dosageForm: "Tab\u3164let" },
      { dosageForm: "Tab\u034flet" },
      { composition: [{ ingredient: "Metformin", strength: "500\u2060 mg" }] },
    ]) {
      const res = await patch("bemptor-r40", { expectedUpdatedAt: SEEDED_AT, ...body });
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
    }
    const cat = await patchCategory("cardiology", { name: "Heart\u200b care" });
    expect(cat.status).toBe(400);
    expect(await cat.json()).toEqual({ error: "invalid_request" });
    expect(await auditOf("product.update")).toHaveLength(0);
    expect(await auditOf("category.update")).toHaveLength(0);
    // A visible accent is stored as typed.
    const ok = await patch("bemptor-r40", {
      expectedUpdatedAt: SEEDED_AT,
      dosageForm: "Caf\u00e9 tablet",
    });
    expect(ok.status).toBe(200);
  });

  it("a rename rewrites the alt text of the photos and the cutout to the new name", async () => {
    const before = (await productDoc("caftop"))!;
    expect(before.images.length).toBeGreaterThan(0);
    const res = await patch("caftop", { expectedUpdatedAt: SEEDED_AT, name: "Caftop Plus" });
    expect(res.status).toBe(200);
    const doc = (await productDoc("caftop"))!;
    expect(doc.name).toBe("Caftop Plus");
    expect(doc.images.map((i) => i.alt)).toEqual(
      doc.images.map((_, k) => `Caftop Plus pack, photo ${k + 1} of ${doc.images.length}`),
    );
    if (doc.cutout) expect(doc.cutout.alt).toBe("Caftop Plus pack");
    expect(doc.images.map((i) => i.src)).toEqual(before.images.map((i) => i.src));
    // An edit that leaves the name alone leaves the alt text alone.
    const again = await patch("caftop", {
      expectedUpdatedAt: (await res.json()).product.updatedAt,
      mrpPaise: 27000,
    });
    expect(again.status).toBe(200);
    expect((await productDoc("caftop"))!.images.map((i) => i.alt)).toEqual(
      doc.images.map((i) => i.alt),
    );
  });

  it("answers 404 for an unknown product and 400 for a malformed slug", async () => {
    expect((await patch("nope", { expectedUpdatedAt: SEEDED_AT, active: false })).status).toBe(404);
    expect((await patch("Bad_Slug", { expectedUpdatedAt: SEEDED_AT, active: false })).status).toBe(
      400,
    );
  });

  it("refuses operations and pharmacist staff, customers and a missing Origin", async () => {
    const ops = await seedStaff("operations");
    const pharmacist = await seedStaff("pharmacist");
    const body = { expectedUpdatedAt: SEEDED_AT, active: false };
    expect((await patch("caftop", body, { cookie: ops.cookie })).status).toBe(403);
    expect((await patch("caftop", body, { cookie: pharmacist.cookie })).status).toBe(403);
    expect((await list("", ops.cookie)).status).toBe(403);
    expect((await patch("caftop", body, { origin: null })).status).toBe(403);
    expect((await patch("caftop", body, { origin: "https://evil.example" })).status).toBe(403);
    expect(
      (await PATCH_ONE(jsonReq("PATCH", "/api/admin/products/caftop", body), ctx("caftop"))).status,
    ).toBe(401);
    expect((await productDoc("caftop"))!.active).toBe(true);
    expect(await auditOf("product.update")).toHaveLength(0);
    expect(nextCache.revalidateTag).not.toHaveBeenCalled();
  });

  it("refuses a strip label it cannot count (400 pack_unreadable) and writes nothing", async () => {
    const edit = (packLabel: string) =>
      patch("bemptor-r40", { expectedUpdatedAt: SEEDED_AT, packLabel });
    const res = await edit("Strip of 10 tabs");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "pack_unreadable" });
    expect((await productDoc("bemptor-r40"))!.packLabel).toBe("Strip of 10 tablets");
    expect(await auditOf("product.update")).toHaveLength(0);
  });

  it("asks before a label changes the strips in a pack, and audits both labels", async () => {
    const body = { expectedUpdatedAt: SEEDED_AT, packLabel: "Strip of 15 tablets" };
    const asked = await patch("bemptor-r40", body);
    expect(asked.status).toBe(409);
    expect(await asked.json()).toEqual({ error: "confirm_required" });
    expect((await productDoc("bemptor-r40"))!.packLabel).toBe("Strip of 10 tablets");
    expect(await auditOf("product.update")).toHaveLength(0);

    // 14 tablets is still 3 strips at the same price, but not the pack customers are shown.
    expect((await patch("bemptor-r40", { ...body, packLabel: "Strip of 14 tablets" })).status).toBe(
      409,
    );

    const res = await patch("bemptor-r40", { ...body, confirmLargeMrpChange: true });
    expect(res.status).toBe(200);
    expect((await res.json()).product.sellingPaise).toBe(91_000);
    expect((await auditOf("product.update"))[0]!.meta).toEqual({
      slug: "bemptor-r40",
      fields: "packLabel",
      packFrom: "Strip of 10 tablets",
      packTo: "Strip of 15 tablets",
    });
  });

  it("keeps a placed order's line as it was when the MRP is edited", async () => {
    const order = await seedOrder();
    const before = order.lines[0]!;
    expect(before.slug).toBe("sacuwin-100");
    const res = await patch("sacuwin-100", {
      expectedUpdatedAt: SEEDED_AT,
      mrpPaise: 45000,
      name: "Sacuwin 100 renamed",
    });
    expect(res.status).toBe(200);
    const stored = await (await getDb()).collection(ORDERS_COLLECTION).findOne({ _id: order._id });
    expect(stored!.lines[0]).toEqual(before);
    expect(stored!.lines[0].mrpPaise).toBe(122100);
    expect(stored!.lines[0].unitPaise).toBe(85400);
    expect(stored!.totals).toEqual(order.totals);
  });
});

describe("PATCH /api/admin/products/[slug]: the last active product of a live category", () => {
  const activeIn = async (category: string) =>
    (await getDb())
      .collection<Product>(PRODUCTS_COLLECTION)
      .find({ category: category as Product["category"], active: true })
      .sort({ slug: 1 })
      .toArray();

  it("refuses to deactivate or move out the last one, and writes nothing", async () => {
    const all = await activeIn("ophthalmology");
    expect(all.length).toBeGreaterThan(0);
    const [last, ...rest] = all.toReversed();
    for (const p of rest) {
      const res = await patch(p.slug, {
        expectedUpdatedAt: p.updatedAt.toISOString(),
        active: false,
      });
      expect(res.status).toBe(200);
    }
    const before = (await auditOf("product.update")).length;
    nextCache.revalidateTag.mockClear();
    const stamp = last!.updatedAt.toISOString();
    for (const body of [{ active: false }, { category: "respiratory" }]) {
      const res = await patch(last!.slug, { expectedUpdatedAt: stamp, ...body });
      expect(res.status, JSON.stringify(body)).toBe(409);
      expect(await res.json()).toEqual({ error: "last_active_product" });
    }
    expect((await productDoc(last!.slug))!.active).toBe(true);
    expect((await productDoc(last!.slug))!.updatedAt.toISOString()).toBe(stamp);
    expect(await auditOf("product.update")).toHaveLength(before);
    expect(nextCache.revalidateTag).not.toHaveBeenCalled();
    // Other edits still go through, and so does the category once it is not live.
    expect(
      (await patch(last!.slug, { expectedUpdatedAt: stamp, dosageForm: "Capsule" })).status,
    ).toBe(200);
    expect((await patchCategory("ophthalmology", { status: "hidden" })).status).toBe(200);
    const fresh = (await productDoc(last!.slug))!;
    expect(
      (await patch(last!.slug, { expectedUpdatedAt: fresh.updatedAt.toISOString(), active: false }))
        .status,
    ).toBe(200);
  });
});

describe("last active product: concurrent edits", () => {
  it("lets one of two parallel deactivations of the last two products win, and refuses the other", async () => {
    const col = (await getDb()).collection<Product>(PRODUCTS_COLLECTION);
    const all = await col
      .find({ category: "ophthalmology", active: true })
      .sort({ slug: 1 })
      .toArray();
    expect(all.length).toBeGreaterThanOrEqual(2);
    const [a, b, ...rest] = all;
    for (const p of rest) {
      const res = await patch(p.slug, {
        expectedUpdatedAt: p.updatedAt.toISOString(),
        active: false,
      });
      expect(res.status).toBe(200);
    }
    const results = await Promise.all(
      [a!, b!].map((p) =>
        patch(p.slug, { expectedUpdatedAt: p.updatedAt.toISOString(), active: false }),
      ),
    );
    expect(results.map((r) => r.status).toSorted()).toEqual([200, 409]);
    const loser = results.find((r) => r.status === 409)!;
    expect(await loser.json()).toEqual({ error: "last_active_product" });
    expect(await col.countDocuments({ category: "ophthalmology", active: true })).toBe(1);
  });

  it("does not let a category go live while its only product is deactivated at the same time", async () => {
    const col = (await getDb()).collection<Product>(PRODUCTS_COLLECTION);
    const p = (await col.findOne({ category: "ophthalmology", active: true }))!;
    const others = await col
      .find({ category: "ophthalmology", active: true, slug: { $ne: p.slug } })
      .toArray();
    for (const o of others) {
      await patch(o.slug, { expectedUpdatedAt: o.updatedAt.toISOString(), active: false });
    }
    expect((await patchCategory("ophthalmology", { status: "coming_soon" })).status).toBe(200);
    const fresh = (await productDoc(p.slug))!;
    const [deactivate, live] = await Promise.all([
      patch(p.slug, { expectedUpdatedAt: fresh.updatedAt.toISOString(), active: false }),
      patchCategory("ophthalmology", { status: "live" }),
    ]);
    // Either order is consistent; what must never happen is a live category with no active product.
    const cat = await (
      await getDb()
    )
      .collection<Category>(CATEGORIES_COLLECTION)
      .findOne({ slug: "ophthalmology" });
    const active = await col.countDocuments({ category: "ophthalmology", active: true });
    expect(cat!.status === "live" && active === 0, `${deactivate.status} ${live.status}`).toBe(
      false,
    );
  });
});

describe("PATCH /api/admin/categories/[slug]", () => {
  it("takes a hidden category live, audits the field names and revalidates once", async () => {
    expect((await patchCategory("cardiology", { status: "hidden" })).status).toBe(200);
    nextCache.revalidateTag.mockClear();
    const res = await patchCategory("cardiology", { status: "live" });
    expect(res.status).toBe(200);
    expect((await res.json()).category).toMatchObject({ slug: "cardiology", status: "live" });
    const doc = await (
      await getDb()
    )
      .collection<Category>(CATEGORIES_COLLECTION)
      .findOne({ slug: "cardiology" });
    expect(doc!.status).toBe("live");
    const rows = await auditOf("category.update");
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      actor: { type: "user", userId: admin.user._id, role: "admin" },
      target: { type: "category", id: "cardiology" },
      meta: { slug: "cardiology", fields: "status" },
    });
    expect(nextCache.revalidateTag.mock.calls).toEqual([["catalogue", { expire: 0 }]]);
  });

  it("refuses to set a category live while it has no active product", async () => {
    const res = await patchCategory("pain-management", { status: "live" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "no_active_products" });
    // An inactive product does not count either.
    expect(
      (
        await patch("caftop", {
          expectedUpdatedAt: SEEDED_AT,
          category: "pain-management",
          active: false,
        })
      ).status,
    ).toBe(200);
    nextCache.revalidateTag.mockClear();
    expect((await patchCategory("pain-management", { status: "live" })).status).toBe(400);
    expect(await auditOf("category.update")).toHaveLength(0);
    expect(nextCache.revalidateTag).not.toHaveBeenCalled();
    // With an active product it goes live. Hiding or "coming soon" never needs one.
    expect(
      (
        await patch("hyloage", {
          expectedUpdatedAt: SEEDED_AT,
          category: "pain-management",
        })
      ).status,
    ).toBe(200);
    expect((await patchCategory("pain-management", { status: "live" })).status).toBe(200);
    expect((await patchCategory("urology", { status: "hidden" })).status).toBe(200);
  });

  it("refuses a rename that makes a banned or therapeutic claim, and writes nothing", async () => {
    for (const name of ["Cardiology", "Diabetes therapy", "Heart cure", "Heals\u0301 the heart"]) {
      const res = await patchCategory("urology", { name });
      expect(res.status, name).toBe(400);
      expect(await res.json()).toEqual({ error: "claims_not_allowed" });
    }
    const doc = await (
      await getDb()
    )
      .collection<Category>(CATEGORIES_COLLECTION)
      .findOne({ slug: "urology" });
    expect(doc!.name).toBe("Urinary care");
    expect(await auditOf("category.update")).toHaveLength(0);
    expect(nextCache.revalidateTag).not.toHaveBeenCalled();
  });

  it("renames a category", async () => {
    const res = await patchCategory("urology", { name: "Kidney and urinary care" });
    expect(res.status).toBe(200);
    expect((await auditOf("category.update"))[0]!.meta).toEqual({
      slug: "urology",
      fields: "name",
    });
  });

  it("answers no_change and 400 without writing or revalidating", async () => {
    expect(await (await patchCategory("cardiology", { status: "live" })).json()).toEqual({
      error: "no_change",
    });
    expect((await patchCategory("cardiology", {})).status).toBe(409);
    // Only the eight category slugs are valid: a well-formed unknown one is a 400 as well.
    expect((await patchCategory("nope", { status: "live" })).status).toBe(400);
    // A malformed slug is a 400 before any read.
    for (const slug of ["Bad_Slug", "a".repeat(65), "-x"]) {
      expect((await patchCategory(slug, { status: "live" })).status).toBe(400);
    }
    expect((await patchCategory("cardiology", { status: "open" })).status).toBe(400);
    expect((await patchCategory("cardiology", { name: "x" })).status).toBe(400);
    expect((await patchCategory("cardiology", { sortOrder: 3 })).status).toBe(400);
    expect(await auditOf("category.update")).toHaveLength(0);
    expect(nextCache.revalidateTag).not.toHaveBeenCalled();
  });

  it("refuses operations staff and a missing Origin", async () => {
    const ops = await seedStaff("operations");
    expect((await patchCategory("urology", { status: "live" }, ops.cookie)).status).toBe(403);
    const noOrigin = await PATCH_CATEGORY(
      jsonReq(
        "PATCH",
        "/api/admin/categories/urology",
        { status: "live" },
        {
          cookie: admin.cookie,
          origin: null,
        },
      ),
      ctx("urology"),
    );
    expect(noOrigin.status).toBe(403);
    expect(await auditOf("category.update")).toHaveLength(0);
  });
});
