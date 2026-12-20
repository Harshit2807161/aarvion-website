// Run with: pnpm catalogue:migrate. Brings an existing database's catalogue up to the committed
// one (data/products.json, data/product-images.json and CATEGORY_LIST) without deleting anything:
//   pnpm catalogue:migrate           insert what the database lacks (the seed, insert-only), then
//                                    apply each catalogue migration (compare-and-set; see
//                                    src/server/catalogue/migrate.ts)
//   pnpm catalogue:migrate --check   write nothing; list what a run would insert or change and any
//                                    conflict, and exit 1 if there is anything to do
//   --accept <slug>.<group>          (repeatable) record a reviewed conflict as accepted (group:
//                                    active, mrp, composition, manufacturer, photos, notes, or status for a
//                                    category); later runs report it as accepted and exit 0
//   --confirm-production             required for any write to the production database
// It prints the database name first (never the URI). A conflict (a field staff changed since) is
// left alone and printed; the run exits 1 so a person decides. Safe to re-run. SEED_DATA_DIR
// overrides the data directory, as for pnpm seed.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { CATEGORY_LIST } from "../src/server/catalogue/categories.ts";
import { CATEGORIES_COLLECTION, PRODUCTS_COLLECTION } from "../src/server/catalogue/collections.ts";
import { applyCatalogueMigration, changeKey } from "../src/server/catalogue/migrate.ts";
import { CATALOGUE_MIGRATIONS } from "../src/server/catalogue/migrations.ts";
import { CatalogueJson } from "../src/server/catalogue/schema.ts";
import { seedCatalogue, toProductDoc } from "../src/server/catalogue/seed.ts";
import { closeMongo, getDb } from "../src/server/db/client.ts";
import { getEnv } from "../src/server/env.ts";
import { isMockForbidden } from "../src/server/providers/guard.ts";
import type { ImageManifest } from "./sync-product-images.ts";

const dataDir =
  process.env.SEED_DATA_DIR ?? resolve(fileURLToPath(import.meta.url), "../../data");
const readJson = (name: string): unknown => JSON.parse(readFileSync(resolve(dataDir, name), "utf8"));

function parse() {
  try {
    return parseArgs({
      args: process.argv.slice(2),
      options: {
        check: { type: "boolean" },
        accept: { type: "string", multiple: true },
        "confirm-production": { type: "boolean" },
      },
      strict: true,
    }).values;
  } catch (e) {
    console.error(`${e instanceof Error ? e.message : e} (see the header of scripts/catalogue-migrate.ts)`);
    process.exit(2);
  }
}

async function main() {
  const args = parse();
  const check = args.check ?? false;
  const accept = args.accept ?? [];
  // The database name only (never the URI), so a forgotten MONGODB_DB is visible before a write.
  console.error(`database: ${getEnv().MONGODB_DB}`);
  const known = new Set(
    CATALOGUE_MIGRATIONS.flatMap((m) => [...m.products, ...m.categories].map(changeKey)),
  );
  const unknownKeys = accept.filter((k) => !known.has(k));
  if (unknownKeys.length > 0) {
    console.error(`unknown_change: ${unknownKeys.join(", ")} is not a change of any catalogue migration`);
    process.exit(2);
  }
  // Production (`aarvion_prod`, or any scope that refuses mocks) needs an explicit flag to write.
  if (!check && isMockForbidden() && !args["confirm-production"]) {
    console.error("production_confirm_required: add --confirm-production to write to production");
    process.exit(1);
  }
  const catalogue = CatalogueJson.parse(readJson("products.json"));
  const manifest = readJson("product-images.json") as ImageManifest;
  const now = new Date();
  const products = catalogue.products.map((p) => {
    const images = manifest[p.slug];
    if (!images) throw new Error(`Product "${p.slug}" is missing from product-images.json`);
    return toProductDoc(p, images, catalogue.defaultMrpPaise, now);
  });
  let todo = 0;
  try {
    const db = await getDb();
    if (check) {
      const has = async (name: string, slugs: string[]) =>
        new Set(
          (await db.collection(name).find({ slug: { $in: slugs } }, { projection: { slug: 1 } }).toArray()).map(
            (d) => d.slug as string,
          ),
        );
      const haveP = await has(PRODUCTS_COLLECTION, products.map((p) => p.slug));
      const haveC = await has(CATEGORIES_COLLECTION, CATEGORY_LIST.map((c) => c.slug));
      const newP = products.filter((p) => !haveP.has(p.slug)).length;
      const newC = CATEGORY_LIST.filter((c) => !haveC.has(c.slug)).length;
      console.log(`seed: ${newP} product(s) and ${newC} categor(ies) to insert`);
      todo += newP + newC;
    } else {
      const r = await seedCatalogue(db, { categories: CATEGORY_LIST, products }, now);
      console.log(`seed: categories ${r.categories.inserted} inserted, products ${r.products.inserted} inserted`);
    }
    const targets = new Map(products.map((p) => [p.slug, p]));
    if (CATALOGUE_MIGRATIONS.length === 0) console.log("No catalogue migrations.");
    for (const m of CATALOGUE_MIGRATIONS) {
      const report = await applyCatalogueMigration(m, targets, { now, check, accept });
      for (const r of report) {
        if (r.outcome !== "done") console.log(`${m.id}: ${r.kind} ${r.slug} ${r.group}: ${r.outcome}`);
      }
      const count = (o: string) => report.filter((r) => r.outcome === o).length;
      console.log(
        `${m.id}: ${count("done")} done, ${count("applied")} applied, ${count("pending")} pending, ${count("conflict")} conflict, ${count("accepted")} accepted, ${count("missing")} missing`,
      );
      todo += count("pending") + count("conflict") + count("missing");
    }
    if (todo > 0) {
      console.error(
        check
          ? `${todo} change(s) to make. Run pnpm catalogue:migrate.`
          : `${todo} change(s) need a person: see the conflicts above (decide each, then --accept <slug>.<group>).`,
      );
      process.exitCode = 1;
    } else {
      console.log("Catalogue matches the committed data.");
    }
  } finally {
    await closeMongo();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
