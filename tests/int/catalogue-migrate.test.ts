import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CATEGORY_LIST } from "@/server/catalogue/categories";
import {
  CATALOGUE_MIGRATIONS_COLLECTION,
  CATEGORIES_COLLECTION,
  PRODUCTS_COLLECTION,
} from "@/server/catalogue/collections";
import {
  applyCatalogueMigration,
  FIELD_GROUPS,
  type CatalogueMigration,
} from "@/server/catalogue/migrate";
import {
  CATALOGUE_MIGRATIONS,
  OWNER_PHOTOS_2026_12_19,
  STORE_FACTS_2026_12_19,
  XLSX_2026_12_17,
} from "@/server/catalogue/migrations";
import type { Category, Product } from "@/server/catalogue/schema";
import { seedCatalogue } from "@/server/catalogue/seed";
import { getDb, getMongoClient } from "@/server/db/client";
import "@/server/db/register-all";
import { catalogueDocs } from "../helpers/catalogue";
import { startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { runPnpm } from "../helpers/run-script";

let uri: string;
beforeAll(async () => {
  uri = await startMemoryReplSet();
}, 120_000);
afterAll(stopMemoryReplSet);

const SEEDED = new Date("2026-11-17T00:00:00Z");
const NOW = new Date("2026-12-17T10:00:00Z");
const products = async () => (await getDb()).collection<Product>(PRODUCTS_COLLECTION);
const doc = async (slug: string) => (await products()).findOne({ slug });
const category = async (slug: Category["slug"]) =>
  (await getDb()).collection<Category>(CATEGORIES_COLLECTION).findOne({ slug });
const audits = async () =>
  (await getDb())
    .collection("audit_logs")
    .find({}, { sort: { _id: 1 } })
    .toArray();

/** The seed's documents, as a newer `data/products.json` would make them. */
function targets(edit: (p: Product) => Product = (p) => p): Map<string, Product> {
  return new Map(catalogueDocs(NOW).map((p) => [p.slug, edit(structuredClone(p))]));
}
const NEW_HERO = { src: "/products/bemptor-r40/0123abcd.webp", width: 1500, height: 1500 };
const next = targets((p) => {
  if (p.slug === "bemptor-r40") {
    p.mrpPaise = 65000;
    p.mrpSource = "price-list";
    p.images = [{ ...NEW_HERO, alt: "Bemptor-R40 pack, photo 1 of 1" }];
    p.imageSource = "aarvion";
  }
  if (p.slug === "bemptor-180") p.active = false;
  return p;
});
const M: CatalogueMigration = {
  id: "test-migration",
  products: [
    { slug: "bemptor-r40", group: "mrp", when: { mrpPaise: 63000 } },
    {
      slug: "bemptor-r40",
      group: "photos",
      when: { "images.0.src": "/products/bemptor-r40/8657f2a7.webp" },
    },
    { slug: "bemptor-180", group: "active", when: { active: true } },
  ],
  // Hidden and empty in the seed: going live needs an active product first.
  categories: [{ slug: "pain-management", from: "hidden", to: "live" }],
};

beforeEach(async () => {
  const db = await getDb();
  for (const c of [
    PRODUCTS_COLLECTION,
    CATEGORIES_COLLECTION,
    CATALOGUE_MIGRATIONS_COLLECTION,
    "audit_logs",
  ]) {
    await db.collection(c).deleteMany({});
  }
  await seedCatalogue(db, { categories: CATEGORY_LIST, products: catalogueDocs(SEEDED) }, SEEDED);
});

describe("applyCatalogueMigration", () => {
  // The values M expects to find, whatever the committed data holds today.
  beforeEach(async () => {
    const col = await products();
    await col.updateOne(
      { slug: "bemptor-r40" },
      {
        $set: {
          mrpPaise: 63000,
          mrpSource: "pack-back-panel",
          "images.0.src": "/products/bemptor-r40/8657f2a7.webp",
        },
      },
    );
    await col.updateOne({ slug: "bemptor-180" }, { $set: { active: true } });
  });

  it("sets each group that still holds its old values, from the seed's document", async () => {
    const report = await applyCatalogueMigration(M, next, { now: NOW });
    expect(report.map((r) => [r.slug, r.group, r.outcome])).toEqual([
      ["bemptor-r40", "mrp", "applied"],
      ["bemptor-r40", "photos", "applied"],
      ["bemptor-180", "active", "applied"],
      // No active product in Pain Management: it stays hidden.
      ["pain-management", "status", "conflict"],
    ]);
    const r40 = (await doc("bemptor-r40"))!;
    expect(r40).toMatchObject({
      mrpPaise: 65000,
      mrpSource: "price-list",
      imageSource: "aarvion",
      images: [{ ...NEW_HERO, alt: "Bemptor-R40 pack, photo 1 of 1" }],
      // Two writes at the same instant: the second moves updatedAt on by 1 ms, so a staff screen
      // opened between them is stale.
      updatedAt: new Date(NOW.getTime() + 1),
    });
    expect((await doc("bemptor-180"))!.active).toBe(false);
    expect((await category("pain-management"))!.status).toBe("hidden");
  });

  it("writes one system audit row per change, naming the migration and the fields", async () => {
    await applyCatalogueMigration(M, next, { now: NOW });
    const rows = await audits();
    expect(rows.map((r) => [r.action, r.target.id, r.meta.fields])).toEqual([
      ["product.update", "bemptor-r40", "mrpPaise,mrpSource"],
      ["product.update", "bemptor-r40", "images,cutout,imageSource"],
      ["product.update", "bemptor-180", "active"],
    ]);
    expect(rows[0]).toMatchObject({
      actor: { type: "system" },
      meta: { migration: "test-migration", mrpFrom: 63000, mrpTo: 65000 },
    });
  });

  it("is idempotent: a second run reports everything done and writes nothing", async () => {
    await applyCatalogueMigration(M, next, { now: NOW });
    const before = await (await products()).find().toArray();
    const report = await applyCatalogueMigration(M, next, { now: new Date(NOW.getTime() + 1000) });
    expect(report.filter((r) => r.kind === "product").map((r) => r.outcome)).toEqual([
      "done",
      "done",
      "done",
    ]);
    expect(await (await products()).find().toArray()).toEqual(before);
    expect(await audits()).toHaveLength(3);
  });

  it("leaves a field staff changed since alone, as a conflict", async () => {
    await (
      await products()
    ).updateOne({ slug: "bemptor-r40" }, { $set: { mrpPaise: 64000, mrpSource: "admin" } });
    const report = await applyCatalogueMigration(M, next, { now: NOW });
    expect(report[0]).toMatchObject({ group: "mrp", outcome: "conflict" });
    expect(report[1]).toMatchObject({ group: "photos", outcome: "applied" });
    expect((await doc("bemptor-r40"))!).toMatchObject({ mrpPaise: 64000, mrpSource: "admin" });
  });

  it("with check, writes nothing and reports what a run would change", async () => {
    const report = await applyCatalogueMigration(M, next, { now: NOW, check: true });
    expect(report.map((r) => r.outcome)).toEqual(["pending", "pending", "pending", "conflict"]);
    expect((await doc("bemptor-r40"))!.updatedAt).toEqual(SEEDED);
    expect(await audits()).toEqual([]);
  });

  it("with check, counts an active product the seed step will insert as making a category live", async () => {
    const withNew = new Map(next);
    withNew.set("x-pain", { ...next.get("caftop")!, slug: "x-pain", category: "pain-management" });
    const report = await applyCatalogueMigration(M, withNew, { now: NOW, check: true });
    expect(report.at(-1)).toMatchObject({ slug: "pain-management", outcome: "pending" });
  });

  it("takes a category live once it has an active product, and reports it done after", async () => {
    await (
      await products()
    ).updateOne({ slug: "caftop" }, { $set: { category: "pain-management" } });
    const report = await applyCatalogueMigration(M, next, { now: NOW });
    expect(report.at(-1)).toMatchObject({ slug: "pain-management", outcome: "applied" });
    expect((await category("pain-management"))!.status).toBe("live");
    expect((await audits()).at(-1)).toMatchObject({
      action: "category.update",
      actor: { type: "system" },
      meta: { slug: "pain-management", fields: "status", migration: "test-migration" },
    });
    expect((await applyCatalogueMigration(M, next, { now: NOW })).at(-1)!.outcome).toBe("done");
  });

  it("never deactivates the last active product of a live category", async () => {
    await (
      await products()
    ).updateMany(
      { category: "cardiology", slug: { $ne: "bemptor-180" } },
      { $set: { active: false } },
    );
    const report = await applyCatalogueMigration(
      { ...M, products: [M.products[2]!], categories: [] },
      next,
      { now: NOW },
    );
    expect(report).toEqual([
      { kind: "product", slug: "bemptor-180", group: "active", outcome: "conflict" },
    ]);
    expect((await doc("bemptor-180"))!.active).toBe(true);
  });

  it("leaves the photos of a product staff renamed alone, so its alt text keeps the new name", async () => {
    await (
      await products()
    ).updateOne(
      { slug: "bemptor-r40" },
      {
        $set: {
          name: "Bemptor R40 tablets",
          "images.0.alt": "Bemptor R40 tablets pack, photo 1 of 3",
        },
      },
    );
    const report = await applyCatalogueMigration(M, next, { now: NOW });
    expect(report[1]).toMatchObject({ group: "photos", outcome: "conflict" });
    expect((await doc("bemptor-r40"))!.images[0]!.alt).toBe(
      "Bemptor R40 tablets pack, photo 1 of 3",
    );
  });

  it("still reports the photos done when staff rename the product after the migration", async () => {
    await applyCatalogueMigration(M, next, { now: NOW });
    await (
      await products()
    ).updateOne(
      { slug: "bemptor-r40" },
      { $set: { name: "Bemptor R40", "images.0.alt": "Bemptor R40 pack, photo 1 of 1" } },
    );
    const report = await applyCatalogueMigration(M, next, { now: NOW });
    expect(report[1]).toMatchObject({ group: "photos", outcome: "done" });
  });

  it("records an accepted conflict, which later runs report as accepted, not as work", async () => {
    await (
      await products()
    ).updateOne({ slug: "bemptor-r40" }, { $set: { mrpPaise: 64000, mrpSource: "admin" } });
    const first = await applyCatalogueMigration(M, next, { now: NOW, accept: ["bemptor-r40.mrp"] });
    expect(first[0]).toMatchObject({ group: "mrp", outcome: "accepted" });
    const record = await (
      await getDb()
    )
      .collection(CATALOGUE_MIGRATIONS_COLLECTION)
      .findOne({ _id: "test-migration" as never });
    expect(record).toMatchObject({ accepted: [{ key: "bemptor-r40.mrp", at: NOW }] });
    const later = await applyCatalogueMigration(M, next, { now: NOW });
    expect(later[0]).toMatchObject({ group: "mrp", outcome: "accepted" });
    expect((await doc("bemptor-r40"))!).toMatchObject({ mrpPaise: 64000, mrpSource: "admin" });
  });

  it("audits an acceptance, from the system by the CLI (D24 Minor 14)", async () => {
    await (
      await products()
    ).updateOne({ slug: "bemptor-r40" }, { $set: { mrpPaise: 64000, mrpSource: "admin" } });
    const before = (await audits()).length;
    await applyCatalogueMigration(M, next, { now: NOW, accept: ["bemptor-r40.mrp"] });
    // The run applies the other changes too (their own `product.update` rows).
    const accepts = async () =>
      (await audits()).slice(before).filter((r) => r.action === "catalogue.accept");
    expect(await accepts()).toEqual([
      expect.objectContaining({
        at: NOW,
        action: "catalogue.accept",
        actor: { type: "system" },
        target: { type: "product", id: "bemptor-r40" },
        meta: { migration: "test-migration", group: "mrp", via: "cli" },
      }),
    ]);
    // A later run that only reports it accepted writes nothing more.
    await applyCatalogueMigration(M, next, { now: NOW });
    expect(await accepts()).toHaveLength(1);
  });

  it("holds an acceptance to the value accepted: a later staff edit is a conflict again (D24 Minor 14)", async () => {
    await (
      await products()
    ).updateOne({ slug: "bemptor-r40" }, { $set: { mrpPaise: 64000, mrpSource: "admin" } });
    await applyCatalogueMigration(M, next, { now: NOW, accept: ["bemptor-r40.mrp"] });
    await (await products()).updateOne({ slug: "bemptor-r40" }, { $set: { mrpPaise: 66000 } });
    const later = await applyCatalogueMigration(M, next, { now: NOW });
    expect(later[0]).toMatchObject({ group: "mrp", outcome: "conflict" });
    // Accepting the new value records it in turn.
    const again = await applyCatalogueMigration(M, next, { now: NOW, accept: ["bemptor-r40.mrp"] });
    expect(again[0]).toMatchObject({ group: "mrp", outcome: "accepted" });
  });

  it("keeps an accepted photos conflict accepted after a staff rename rewrites the alt text (re-review N2)", async () => {
    const rename = (name: string) =>
      products().then((c) =>
        c.updateOne(
          { slug: "bemptor-r40" },
          { $set: { name, "images.0.alt": `${name} pack, photo 1 of 3` } },
        ),
      );
    await rename("Bemptor R40 tablets");
    const first = await applyCatalogueMigration(M, next, {
      now: NOW,
      accept: ["bemptor-r40.photos"],
    });
    expect(first[1]).toMatchObject({ group: "photos", outcome: "accepted" });
    // Only the name and so the alt text change: the photos are the ones accepted.
    await rename("Bemptor R-40");
    const later = await applyCatalogueMigration(M, next, { now: NOW });
    expect(later[1]).toMatchObject({ group: "photos", outcome: "accepted" });
  });

  it("accepts only a change that is in conflict, and writes no record on --check", async () => {
    const check = await applyCatalogueMigration(M, next, {
      now: NOW,
      check: true,
      accept: ["bemptor-r40.mrp"],
    });
    expect(check[0]).toMatchObject({ group: "mrp", outcome: "pending" });
    const run = await applyCatalogueMigration(M, next, { now: NOW, accept: ["bemptor-r40.mrp"] });
    expect(run[0]).toMatchObject({ group: "mrp", outcome: "applied" });
    expect(await (await getDb()).collection(CATALOGUE_MIGRATIONS_COLLECTION).countDocuments()).toBe(
      0,
    );
  });

  it("reports a product the database lacks as missing, and refuses one the data lacks", async () => {
    await (await products()).deleteOne({ slug: "bemptor-180" });
    const report = await applyCatalogueMigration(M, next, { now: NOW });
    expect(report[2]).toMatchObject({ slug: "bemptor-180", outcome: "missing" });
    await expect(
      applyCatalogueMigration(
        { ...M, products: [{ slug: "nope", group: "active", when: {} }] },
        next,
        { now: NOW },
      ),
    ).rejects.toThrow(/nope/);
  });
});

describe("pnpm catalogue:migrate", () => {
  it("inserts what a database lacks, reports it with --check first, and is then up to date", async () => {
    const env = { ...process.env, MONGODB_URI: uri, MONGODB_DB: "catalogue_migrate_cli" };
    const before = await runPnpm(["-s", "catalogue:migrate", "--check"], env);
    expect(before.status, before.stderr).toBe(1);
    expect(before.stdout).toMatch(/seed: \d+ product\(s\) and 8 categor\(ies\) to insert/);
    const run = await runPnpm(["-s", "catalogue:migrate"], env);
    expect(run.status, run.stderr).toBe(0);
    const after = await runPnpm(["-s", "catalogue:migrate", "--check"], env);
    expect(after.status, after.stderr).toBe(0);
    expect(after.stdout).toContain("Catalogue matches the committed data.");
    const bad = await runPnpm(["-s", "catalogue:migrate", "--nope"], env);
    expect(bad.status).toBe(2);
    const unknownKey = await runPnpm(["-s", "catalogue:migrate", "--accept", "nope.mrp"], env);
    expect(unknownKey.status).toBe(2);
    expect(unknownKey.stderr).toContain("unknown_change");
  });

  it("names the database on stderr, and refuses a production write without --confirm-production", async () => {
    const prod = { ...process.env, MONGODB_URI: uri, MONGODB_DB: "aarvion_prod" };
    const prodDb = (await getMongoClient()).db("aarvion_prod");
    const refused = await runPnpm(["-s", "catalogue:migrate"], prod);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("database: aarvion_prod");
    expect(refused.stderr).toContain("production_confirm_required");
    expect(await prodDb.collection(PRODUCTS_COLLECTION).countDocuments()).toBe(0);
    // A check writes nothing, so it needs no confirmation.
    const check = await runPnpm(["-s", "catalogue:migrate", "--check"], prod);
    expect(check.stderr).toContain("database: aarvion_prod");
    expect(check.stderr).not.toContain("production_confirm_required");
    const ok = await runPnpm(["-s", "catalogue:migrate", "--confirm-production"], prod);
    expect(ok.status, ok.stderr).toBe(0);
    expect(await prodDb.collection(PRODUCTS_COLLECTION).countDocuments()).toBeGreaterThan(0);
    for (const out of [refused, check, ok]) expect(out.stdout + out.stderr).not.toContain(uri);
    await prodDb.dropDatabase();
  });
});

describe("the owner's list of 2026-12-17 (XLSX_2026_12_17)", () => {
  /** Puts back each value the migration expects to find, as a database seeded before it holds. */
  async function asBefore() {
    const col = await products();
    for (const c of XLSX_2026_12_17.products) {
      await col.updateOne({ slug: c.slug }, { $set: c.when });
    }
    const cats = (await getDb()).collection<Category>(CATEGORIES_COLLECTION);
    for (const c of XLSX_2026_12_17.categories) {
      await cats.updateOne({ slug: c.slug }, { $set: { status: c.from } });
    }
  }
  const current = targets();

  it("is the first registered migration", () => {
    expect(CATALOGUE_MIGRATIONS[0]).toBe(XLSX_2026_12_17);
  });

  it("brings every product it names to the seed's values and the three areas live", async () => {
    await asBefore();
    const report = await applyCatalogueMigration(XLSX_2026_12_17, current, { now: NOW });
    expect(report.filter((r) => r.outcome !== "applied")).toEqual([]);
    for (const c of XLSX_2026_12_17.products) {
      const d = (await doc(c.slug))!;
      for (const k of FIELD_GROUPS[c.group]) {
        expect(d[k], `${c.slug}.${k}`).toEqual(current.get(c.slug)![k]);
      }
    }
    for (const slug of ["gastroenterology", "orthopaedics", "urology"] as const) {
      expect((await category(slug))!.status).toBe("live");
    }
    expect((await doc("bemptor-180"))!.active).toBe(false);
    expect((await doc("bemptor-r40"))!).toMatchObject({ mrpPaise: 65000, mrpSource: "price-list" });
    const again = await applyCatalogueMigration(XLSX_2026_12_17, current, { now: NOW });
    expect(again.every((r) => r.outcome === "done")).toBe(true);
  });

  it("exits 1 on a conflict until the operator accepts it, then 0 on every later run", async () => {
    const env = { ...process.env, MONGODB_URI: uri, MONGODB_DB: "catalogue_migrate_accept" };
    expect((await runPnpm(["-s", "catalogue:migrate"], env)).status).toBe(0);
    const db = (await getMongoClient()).db("catalogue_migrate_accept");
    // Staff set Bemptor-R40's MRP themselves: neither the old nor the new seed value.
    await db
      .collection(PRODUCTS_COLLECTION)
      .updateOne({ slug: "bemptor-r40" }, { $set: { mrpPaise: 64000, mrpSource: "admin" } });
    const conflict = await runPnpm(["-s", "catalogue:migrate"], env);
    expect(conflict.status).toBe(1);
    expect(conflict.stdout).toContain("product bemptor-r40 mrp: conflict");
    const accept = await runPnpm(["-s", "catalogue:migrate", "--accept", "bemptor-r40.mrp"], env);
    expect(accept.status, accept.stderr).toBe(0);
    const later = await runPnpm(["-s", "catalogue:migrate", "--check"], env);
    expect(later.status, later.stderr).toBe(0);
    expect(later.stdout).toContain("product bemptor-r40 mrp: accepted");
    expect(await db.collection(PRODUCTS_COLLECTION).findOne({ slug: "bemptor-r40" })).toMatchObject(
      {
        mrpPaise: 64000,
        mrpSource: "admin",
      },
    );
    await db.dropDatabase();
  });

  it("names changes that are not no-ops: each old value differs from the seed's", () => {
    for (const c of XLSX_2026_12_17.products) {
      const target = current.get(c.slug)!;
      const differs = Object.entries(c.when).some(
        ([k, v]) =>
          JSON.stringify(k.split(".").reduce<unknown>((o, p) => (o as never)?.[p], target)) !==
          JSON.stringify(v),
      );
      expect(differs, `${c.slug} ${c.group}`).toBe(true);
    }
  });
});

describe("only the owner's photos (OWNER_PHOTOS_2026_12_19)", () => {
  const current = targets();

  it("runs after the owner's list, oldest first", () => {
    expect(CATALOGUE_MIGRATIONS).toEqual([
      XLSX_2026_12_17,
      OWNER_PHOTOS_2026_12_19,
      STORE_FACTS_2026_12_19,
    ]);
  });

  /** Caftop's and Oloage-KT's photos, cutout, source and notes as the seed before this change made them. */
  const OLD: Record<
    string,
    Pick<Product, "images" | "cutout" | "imageSource" | "internalNotes">
  > = {
    caftop: {
      images: ["01d64b76", "305dfee4", "f5cf0479"].map((h, i) => ({
        src: `/products/caftop/${h}.webp`,
        width: 1000,
        height: 1000,
        alt: `Caftop Eye Drops pack, photo ${i + 1} of 3`,
      })),
      cutout: {
        src: "/products/caftop/cutout-b7579b94.webp",
        width: 552,
        height: 744,
        alt: "Caftop Eye Drops pack",
      },
      imageSource: "unbranded",
      internalNotes: "Pack shows no Win2Age or Aarvion mark.",
    },
    "oloage-kt": {
      images: ["bbf57a70", "acc74404", "e4e589ed"].map((h, i) => ({
        src: `/products/oloage-kt/${h}.webp`,
        width: 1000,
        height: 1000,
        alt: `Oloage-KT Eye Drops pack, photo ${i + 1} of 3`,
      })),
      cutout: {
        src: "/products/oloage-kt/cutout-ce5d8262.webp",
        width: 721,
        height: 737,
        alt: "Oloage-KT Eye Drops pack",
      },
      imageSource: "win2age",
      internalNotes: null,
    },
  };
  /** Puts back the old seed's values, as a database seeded before this change holds them. */
  async function asBefore() {
    const col = await products();
    for (const [slug, old] of Object.entries(OLD)) await col.updateOne({ slug }, { $set: old });
  }

  it("puts Caftop and Oloage-KT on the placeholder pack in a database that still shows their old photos", async () => {
    await asBefore();
    const report = await applyCatalogueMigration(OWNER_PHOTOS_2026_12_19, current, { now: NOW });
    expect(report.map((r) => [r.slug, r.group, r.outcome])).toEqual([
      ["caftop", "photos", "applied"],
      ["caftop", "notes", "applied"],
      ["oloage-kt", "photos", "applied"],
      ["oloage-kt", "notes", "applied"],
    ]);
    for (const slug of Object.keys(OLD)) {
      const d = (await doc(slug))!;
      const want = current.get(slug)!;
      for (const k of [...FIELD_GROUPS.photos, ...FIELD_GROUPS.notes]) {
        expect(d[k], `${slug}.${k}`).toEqual(want[k]);
      }
      expect(d.imageSource).toBe("placeholder");
      expect(d.images).toHaveLength(1);
      expect(d.cutout!.src).toMatch(new RegExp(`^/products/${slug}/cutout-`));
      expect(d.cutout!.src).not.toBe(OLD[slug]!.cutout!.src);
      expect(d.internalNotes).toMatch(/^Placeholder photo: /);
      expect(d.updatedAt.getTime()).toBeGreaterThanOrEqual(NOW.getTime());
    }
    const again = await applyCatalogueMigration(OWNER_PHOTOS_2026_12_19, current, { now: NOW });
    expect(again.every((r) => r.outcome === "done")).toBe(true);
  });

  it("leaves a photo staff changed since alone, as a conflict", async () => {
    await asBefore();
    const col = await products();
    const staffHero = {
      src: "/products/caftop/5eaff00d.webp",
      width: 1200,
      height: 1200,
      alt: "x",
    };
    await col.updateOne(
      { slug: "caftop" },
      { $set: { "images.0": staffHero, imageSource: "aarvion" } },
    );
    const before = (await doc("caftop"))!;
    const report = await applyCatalogueMigration(OWNER_PHOTOS_2026_12_19, current, { now: NOW });
    expect(report.find((r) => r.slug === "caftop" && r.group === "photos")!.outcome).toBe(
      "conflict",
    );
    const after = (await doc("caftop"))!;
    for (const k of FIELD_GROUPS.photos) expect(after[k], k).toEqual(before[k]);
    expect(after.images[0]).toEqual(staffHero);
    expect(after.imageSource).toBe("aarvion");
    // Oloage-KT, untouched by staff, still moves.
    expect((await doc("oloage-kt"))!.imageSource).toBe("placeholder");
  });

  it("names changes that are not no-ops: each old value differs from the seed's", () => {
    for (const c of OWNER_PHOTOS_2026_12_19.products) {
      const target = current.get(c.slug)!;
      const differs = Object.entries(c.when).some(
        ([k, v]) =>
          JSON.stringify(k.split(".").reduce<unknown>((o, p) => (o as never)?.[p], target)) !==
          JSON.stringify(v),
      );
      expect(differs, `${c.slug} ${c.group}`).toBe(true);
    }
  });
});

describe("product facts from 1mg's Aarvion listing (STORE_FACTS_2026_12_19)", () => {
  const current = targets();
  const SLUGS = ["qcerin-50", "qraft", "natesure-plus", "hyloage-pg"];

  it("runs last, after the owner's photos", () => {
    expect(CATALOGUE_MIGRATIONS.at(-1)).toBe(STORE_FACTS_2026_12_19);
  });

  /** Puts back the old seed's manufacturer and note, as a database seeded before this change holds them. */
  async function asBefore() {
    const col = await products();
    for (const c of STORE_FACTS_2026_12_19.products) {
      await col.updateOne({ slug: c.slug }, { $set: c.when });
    }
  }

  it("adds the four manufacturers and notes to a database seeded before, then reports them done", async () => {
    await asBefore();
    const report = await applyCatalogueMigration(STORE_FACTS_2026_12_19, current, { now: NOW });
    expect(report.map((r) => [r.slug, r.group, r.outcome])).toEqual(
      SLUGS.flatMap((s) => [
        [s, "manufacturer", "applied"],
        [s, "notes", "applied"],
      ]),
    );
    for (const slug of SLUGS) {
      const d = (await doc(slug))!;
      const want = current.get(slug)!;
      expect(d.manufacturer, slug).toBe(want.manufacturer);
      expect(d.manufacturer, slug).not.toBeNull();
      expect(d.internalNotes, slug).toBe(want.internalNotes);
      expect(d.internalNotes, slug).toMatch(/1mg.*2026-12-19/);
      expect(d.internalNotes, slug).toMatch(/confirm against a current pack/);
      // Nothing else on the product moved.
      expect(d.mrpPaise).toBe(want.mrpPaise);
      expect(d.dosageForm).toBe(want.dosageForm);
      expect(d.packLabel).toBe(want.packLabel);
      expect(d.name).toBe(want.name);
      expect(d.updatedAt.getTime()).toBeGreaterThanOrEqual(NOW.getTime());
    }
    const audit = (await audits()).filter((a) => a.meta?.migration === STORE_FACTS_2026_12_19.id);
    expect(audit).toHaveLength(8);
  });

  it("is already done on a database seeded from the committed data, and writes nothing", async () => {
    const report = await applyCatalogueMigration(STORE_FACTS_2026_12_19, current, { now: NOW });
    expect(report.every((r) => r.outcome === "done")).toBe(true);
    expect(await audits()).toHaveLength(0);
    await asBefore();
    await applyCatalogueMigration(STORE_FACTS_2026_12_19, current, { now: NOW });
    const again = await applyCatalogueMigration(STORE_FACTS_2026_12_19, current, { now: NOW });
    expect(again.every((r) => r.outcome === "done")).toBe(true);
  });

  it("leaves a manufacturer or note staff set since alone, as a conflict", async () => {
    await asBefore();
    const col = await products();
    await col.updateOne(
      { slug: "qraft" },
      { $set: { manufacturer: "Staff Pharma, Baddi (HP) 173205" } },
    );
    await col.updateOne({ slug: "hyloage-pg" }, { $set: { internalNotes: "Staff wrote this." } });
    const before = { qraft: (await doc("qraft"))!, hyloage: (await doc("hyloage-pg"))! };
    const report = await applyCatalogueMigration(STORE_FACTS_2026_12_19, current, { now: NOW });
    const outcome = (slug: string, group: string) =>
      report.find((r) => r.slug === slug && r.group === group)!.outcome;
    expect(outcome("qraft", "manufacturer")).toBe("conflict");
    expect(outcome("hyloage-pg", "notes")).toBe("conflict");
    // The fields staff did not touch still move.
    expect(outcome("qraft", "notes")).toBe("applied");
    expect(outcome("hyloage-pg", "manufacturer")).toBe("applied");
    expect((await doc("qraft"))!.manufacturer).toBe(before.qraft.manufacturer);
    expect((await doc("hyloage-pg"))!.internalNotes).toBe("Staff wrote this.");
  });

  it("names changes that are not no-ops: each old value differs from the seed's", () => {
    for (const c of STORE_FACTS_2026_12_19.products) {
      const target = current.get(c.slug)!;
      const differs = Object.entries(c.when).some(
        ([k, v]) => JSON.stringify((target as Record<string, unknown>)[k]) !== JSON.stringify(v),
      );
      expect(differs, `${c.slug} ${c.group}`).toBe(true);
    }
  });
});
