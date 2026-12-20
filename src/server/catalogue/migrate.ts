import { isDeepStrictEqual } from "node:util";
import type { Filter } from "mongodb";
import { appendAudit } from "../audit.ts";
import { getDb } from "../db/client.ts";
import { withTransaction } from "../db/transaction.ts";
import {
  CATALOGUE_MIGRATIONS_COLLECTION,
  CATEGORIES_COLLECTION,
  PRODUCTS_COLLECTION,
} from "./collections.ts";
import type { Category, CategorySlug, CategoryStatus, Product } from "./schema.ts";

/**
 * A catalogue migration: the changes to products and categories that a change to
 * `data/products.json` or `CATEGORY_LIST` makes, for a database that already holds them (the seed
 * is insert-only and never changes an existing document).
 *
 * Each change is a compare-and-set. A product change names a group of fields and the values the
 * database must still hold (`when`, the old seed values; a key may be a dotted path such as
 * `images.0.src`); the new values come from the seed's own document for that slug (`target`). So:
 * - a document that already holds the new values is `done` (a re-run writes nothing);
 * - one that still holds the old values is `applied`, with `updatedAt` moved on and a
 *   `product.update` audit row from the system actor naming the migration;
 * - one that holds anything else was changed since (by staff, say) and is a `conflict`: left alone,
 *   for a person to decide;
 * - a product that is not there is `missing` (run the seed first: it inserts new products).
 * Nothing is ever deleted. Deactivating keeps the admin's guard: the last active product of a live
 * category is not deactivated (`conflict`), and a category goes live only with an active product.
 * Photos also need the product's name to be the seed's: a staff rename rewrote their alt text, so
 * a renamed product's photos are a `conflict` too (and alt text is not compared for `done`).
 *
 * An operator who has reviewed a conflict accepts it (`accept: ["<slug>.<group>"]`, the CLI's
 * `--accept`): it is recorded in `catalogue_migrations` under the migration's id with the value the
 * database held, audited (`catalogue.accept`, the system actor, `via: "cli"`), and reported as
 * `accepted` by later runs while the field still holds that value, so a known, decided difference
 * does not fail the run, but a later staff edit is a conflict again (D24 Minor 14). A record from
 * before values were kept (no `value`) still accepts any value.
 */
export const FIELD_GROUPS = {
  active: ["active"],
  mrp: ["mrpPaise", "mrpSource"],
  composition: ["composition"],
  manufacturer: ["manufacturer"],
  photos: ["images", "cutout", "imageSource"],
  notes: ["internalNotes"],
} as const satisfies Record<string, readonly (keyof Product)[]>;
export type FieldGroup = keyof typeof FIELD_GROUPS;

export type ProductChange = { slug: string; group: FieldGroup; when: Record<string, unknown> };
export type CategoryChange = { slug: CategorySlug; from: CategoryStatus; to: CategoryStatus };
export type CatalogueMigration = {
  /** Named in every audit row the migration writes. */
  id: string;
  products: readonly ProductChange[];
  categories: readonly CategoryChange[];
};

export type ChangeOutcome = "done" | "applied" | "pending" | "conflict" | "missing" | "accepted";
export type ChangeReport = {
  kind: "product" | "category";
  slug: string;
  group: FieldGroup | "status";
  outcome: ChangeOutcome;
};

const get = (doc: unknown, path: string): unknown =>
  path.split(".").reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], doc);

const noAlt = (img: Product["cutout"]) => (img ? { ...img, alt: "" } : img);
/** The group's fields, alt text left out: a staff rename rewrites it and is not a photo change. */
const pick = (doc: Product, group: FieldGroup) =>
  Object.fromEntries(
    FIELD_GROUPS[group].map((k) => [
      k,
      k === "images" ? doc.images.map(noAlt) : k === "cutout" ? noAlt(doc.cutout) : doc[k],
    ]),
  );

/** The key an operator accepts a conflict by: `<slug>.<group>`, or `<slug>.status` for a category. */
export const changeKey = (c: { slug: string; group?: FieldGroup }) =>
  `${c.slug}.${c.group ?? "status"}`;

async function applyProductChange(
  change: ProductChange,
  target: Product,
  m: CatalogueMigration,
  o: { now: Date; check: boolean },
): Promise<ChangeOutcome> {
  const db = await getDb();
  const col = db.collection<Product>(PRODUCTS_COLLECTION);
  const current = await col.findOne({ slug: change.slug });
  if (!current) return "missing";
  const want = pick(target, change.group);
  if (isDeepStrictEqual(pick(current, change.group), want)) return "done";
  const holdsOld =
    (change.group !== "photos" || current.name === target.name) &&
    Object.entries(change.when).every(([k, v]) => isDeepStrictEqual(get(current, k), v));
  if (!holdsOld) return "conflict";
  if (o.check) return "pending";

  const leavesShelf = change.group === "active" && current.active && want.active === false;
  const updatedAt =
    o.now.getTime() > current.updatedAt.getTime()
      ? o.now
      : new Date(current.updatedAt.getTime() + 1);
  const written = await withTransaction(async (session) => {
    if (leavesShelf) {
      const cat = await db
        .collection<Category>(CATEGORIES_COLLECTION)
        .findOneAndUpdate(
          { slug: current.category },
          { $inc: { guardRev: 1 } },
          { session, returnDocument: "before" },
        );
      const others = await col.countDocuments(
        { category: current.category, active: true, slug: { $ne: change.slug } },
        { session, limit: 1 },
      );
      if (cat?.status === "live" && others === 0) return false;
    }
    const set = Object.fromEntries(FIELD_GROUPS[change.group].map((k) => [k, target[k]]));
    const res = await col.updateOne(
      { slug: change.slug, updatedAt: current.updatedAt, ...change.when } as Filter<Product>,
      { $set: { ...set, updatedAt } },
      { session },
    );
    if (res.matchedCount === 0) return false;
    await appendAudit(
      {
        at: o.now,
        action: "product.update",
        actor: { type: "system" },
        target: { type: "product", id: change.slug },
        meta: {
          slug: change.slug,
          fields: FIELD_GROUPS[change.group].join(","),
          migration: m.id,
          ...(change.group === "mrp" ? { mrpFrom: current.mrpPaise, mrpTo: target.mrpPaise } : {}),
        },
      },
      { session },
    );
    return true;
  });
  return written ? "applied" : "conflict";
}

async function applyCategoryChange(
  change: CategoryChange,
  m: CatalogueMigration,
  targets: ReadonlyMap<string, Product>,
  o: { now: Date; check: boolean },
): Promise<ChangeOutcome> {
  const db = await getDb();
  const col = db.collection<Category>(CATEGORIES_COLLECTION);
  const current = await col.findOne({ slug: change.slug });
  if (!current) return "missing";
  if (current.status === change.to) return "done";
  if (current.status !== change.from) return "conflict";
  const products = db.collection<Product>(PRODUCTS_COLLECTION);
  const needsProduct = change.to === "live";
  if (o.check) {
    // A check runs before the seed step inserts anything, so an active product the seed will
    // insert counts too; the run itself checks the database again.
    const n = await products.countDocuments({ category: change.slug, active: true }, { limit: 1 });
    const seeded = [...targets.values()].some((p) => p.category === change.slug && p.active);
    return needsProduct && n === 0 && !seeded ? "conflict" : "pending";
  }
  const written = await withTransaction(async (session) => {
    if (needsProduct) {
      const n = await products.countDocuments(
        { category: change.slug, active: true },
        { session, limit: 1 },
      );
      if (n === 0) return false;
    }
    const res = await col.updateOne(
      { slug: change.slug, status: change.from },
      { $set: { status: change.to }, $inc: { guardRev: 1 } },
      { session },
    );
    if (res.matchedCount === 0) return false;
    await appendAudit(
      {
        at: o.now,
        action: "category.update",
        actor: { type: "system" },
        target: { type: "category", id: change.slug },
        meta: { slug: change.slug, fields: "status", migration: m.id },
      },
      { session },
    );
    return true;
  });
  return written ? "applied" : "conflict";
}

type MigrationRecord = { _id: string; accepted: { key: string; at: Date; value?: string }[] };

/**
 * What a change's fields hold now, as one comparable string (null when the document is gone). A
 * product group is compared as `pick` compares it, without alt text: a staff rename rewrites the
 * photos' alt text, which must not undo an accepted photos conflict (D24 re-review N2).
 */
async function valueOf(r: ChangeReport): Promise<string | null> {
  const db = await getDb();
  if (r.kind === "category") {
    const c = await db
      .collection<Category>(CATEGORIES_COLLECTION)
      .findOne({ slug: r.slug as CategorySlug });
    return c ? JSON.stringify(c.status) : null;
  }
  const p = await db.collection<Product>(PRODUCTS_COLLECTION).findOne({ slug: r.slug });
  if (!p || r.group === "status") return null;
  return JSON.stringify(pick(p, r.group));
}

/**
 * Runs every change of `m` in order, products first (a category goes live only once its products
 * are active). `targets` are the seed's documents (`toProductDoc`), by slug. With `check`, writes
 * nothing and reports what a run would apply as `pending`. `accept` lists the conflicts the
 * operator has reviewed (`<slug>.<group>`); a run records those that are in conflict. Every
 * recorded one is reported as `accepted` from then on.
 */
export async function applyCatalogueMigration(
  m: CatalogueMigration,
  targets: ReadonlyMap<string, Product>,
  o: { now: Date; check?: boolean; accept?: readonly string[] },
): Promise<ChangeReport[]> {
  const opts = { now: o.now, check: o.check ?? false };
  const records = (await getDb()).collection<MigrationRecord>(CATALOGUE_MIGRATIONS_COLLECTION);
  const accepted = (await records.findOne({ _id: m.id }))?.accepted ?? [];
  const out: ChangeReport[] = [];
  for (const c of m.products) {
    const target = targets.get(c.slug);
    if (!target) throw new Error(`${m.id}: ${c.slug} is not in data/products.json`);
    const outcome = await applyProductChange(c, target, m, opts);
    out.push({ kind: "product", slug: c.slug, group: c.group, outcome });
  }
  for (const c of m.categories) {
    const outcome = await applyCategoryChange(c, m, targets, opts);
    out.push({ kind: "category", slug: c.slug, group: "status", outcome });
  }
  const toRecord: { key: string; at: Date; value: string; r: ChangeReport }[] = [];
  for (const r of out) {
    if (r.outcome !== "conflict") continue;
    const key = changeKey({ slug: r.slug, group: r.group === "status" ? undefined : r.group });
    const value = await valueOf(r);
    const held = accepted.some(
      (a) => a.key === key && (a.value === undefined || a.value === value),
    );
    if (held) r.outcome = "accepted";
    else if (!opts.check && o.accept?.includes(key) && value !== null) {
      toRecord.push({ key, at: o.now, value, r });
      r.outcome = "accepted";
    }
  }
  if (toRecord.length > 0) {
    await withTransaction(async (session) => {
      await records.updateOne(
        { _id: m.id },
        {
          $push: {
            accepted: { $each: toRecord.map(({ key, at, value }) => ({ key, at, value })) },
          },
        },
        { upsert: true, session },
      );
      for (const { r } of toRecord) {
        await appendAudit(
          {
            at: o.now,
            action: "catalogue.accept",
            actor: { type: "system" },
            target: { type: r.kind, id: r.slug },
            meta: { migration: m.id, group: r.group, via: "cli" },
          },
          { session },
        );
      }
    });
  }
  return out;
}
