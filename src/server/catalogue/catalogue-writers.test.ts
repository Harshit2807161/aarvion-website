import { globSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/**
 * `products` and `categories` are written only by the staff service (`catalogue/admin.ts`, which
 * audits every edit and revalidates through its route), by the insert-only seed
 * (`catalogue/seed.ts`, `$setOnInsert`, so it never overwrites an admin edit; ruling R20), and by
 * the catalogue migrations (`catalogue/migrate.ts`: compare-and-set against the old seed values,
 * so an admin edit is a conflict it leaves alone, with a system audit row per write). Any
 * other file in `src/` or `scripts/` that names either collection and calls a write method fails
 * here: write through `admin.ts` instead. Tests are not scanned: they stage raw documents.
 */
const ALLOWED = [
  "src/server/catalogue/admin.ts",
  "src/server/catalogue/seed.ts",
  "src/server/catalogue/migrate.ts",
];

const root = resolve(fileURLToPath(import.meta.url), "../../../..");
const NAMES_CATALOGUE =
  /(?:PRODUCTS|CATEGORIES)_COLLECTION|collection(?:<[^>]*>)?\(\s*["'`](?:products|categories)["'`]\s*\)/;
const WRITES =
  /\.(?:updateOne|updateMany|findOneAndUpdate|findOneAndReplace|replaceOne|insertOne|insertMany|bulkWrite|deleteOne|deleteMany|findOneAndDelete|drop)\s*\(|\$out\b|\$merge\b|\$replaceRoot\b|\$replaceWith\b|\b(?:insertOne|insertMany|updateOne|updateMany|replaceOne|deleteOne|deleteMany)\s*(?:[:,}]|$)/m;

const writesCatalogue = (src: string) => NAMES_CATALOGUE.test(src) && WRITES.test(src);

it("detects a write to products or categories by constant or by name", () => {
  expect(writesCatalogue("db.collection(PRODUCTS_COLLECTION).updateOne({}, {});")).toBe(true);
  expect(writesCatalogue("db.collection(CATEGORIES_COLLECTION).bulkWrite([]);")).toBe(true);
  expect(writesCatalogue('db.collection<Product>("products").insertMany([]);')).toBe(true);
  expect(writesCatalogue("db.collection('categories').deleteOne({});")).toBe(true);
  expect(
    writesCatalogue('db.collection("products").aggregate([{ $match: {} }, { $out: "products" }]);'),
  ).toBe(true);
  expect(writesCatalogue('db.collection(PRODUCTS_COLLECTION).aggregate([{ $merge: "x" }]);')).toBe(
    true,
  );
  // bulkWrite operations written as object keys, and the aggregation stages that replace documents.
  expect(writesCatalogue("const ops = [{ replaceOne: {} }]; // PRODUCTS_COLLECTION")).toBe(true);
  expect(writesCatalogue("const ops = [{ deleteOne: { filter } }]; // CATEGORIES_COLLECTION")).toBe(
    true,
  );
  expect(
    writesCatalogue('db.collection("products").aggregate([{ $replaceRoot: { newRoot: "$a" } }]);'),
  ).toBe(true);
  expect(writesCatalogue('db.collection("products").aggregate([{ $replaceWith: "$a" }]);')).toBe(
    true,
  );
  // ... including an operation passed as a variable, by key or as a shorthand property.
  expect(
    writesCatalogue(
      "const op = { filter, update }; ops.push({ updateOne: op }); // PRODUCTS_COLLECTION",
    ),
  ).toBe(true);
  expect(
    writesCatalogue(
      "const insertOne = { document }; const ops = [{ insertOne }]; // PRODUCTS_COLLECTION",
    ),
  ).toBe(true);
  expect(writesCatalogue("const ops = [{\n  deleteMany\n}]; // CATEGORIES_COLLECTION")).toBe(true);
  expect(writesCatalogue('db.collection("products").find({});')).toBe(false);
  expect(writesCatalogue('db.collection("orders").updateOne({}, {});')).toBe(false);
});

/** The files, of those given, that write the catalogue without being allowed. */
function violations(files: readonly { path: string; src: string }[]): string[] {
  return files
    .filter((f) => !ALLOWED.includes(f.path) && writesCatalogue(f.src))
    .map((f) => f.path);
}

it("exempts only admin.ts and the seed", () => {
  const write = "db.collection(PRODUCTS_COLLECTION).updateOne({ slug }, { $set: { x: 1 } });";
  expect(
    violations([
      { path: "src/server/catalogue/admin.ts", src: write },
      { path: "src/server/catalogue/seed.ts", src: write },
      { path: "src/server/catalogue/queries.ts", src: write },
      { path: "src/app/api/admin/products/route.ts", src: write },
      { path: "scripts/fix-products.ts", src: write },
    ]),
  ).toEqual([
    "src/server/catalogue/queries.ts",
    "src/app/api/admin/products/route.ts",
    "scripts/fix-products.ts",
  ]);
});

it("no other file writes to products or categories", () => {
  const files = globSync(["src/**/*.{ts,tsx}", "scripts/**/*.{ts,mjs}"], { cwd: root })
    .filter((f) => !/\.test\.tsx?$/.test(f))
    .map((f) => ({
      path: relative(root, resolve(root, f)),
      src: readFileSync(resolve(root, f), "utf8"),
    }));
  expect(files.some((f) => f.path === "src/server/catalogue/admin.ts")).toBe(true);
  expect(files.some((f) => f.path === "src/server/catalogue/seed.ts")).toBe(true);
  expect(violations(files)).toEqual([]);
});

it("keeps the seed insert-only: its catalogue writes use $setOnInsert and no other operator", () => {
  const seed = readFileSync(resolve(root, "src/server/catalogue/seed.ts"), "utf8");
  expect(seed).toContain("$setOnInsert");
  // A $set, $inc, $unset, $push, $pull, $replaceRoot or replaceOne would overwrite an admin edit (R20).
  expect(seed).not.toMatch(
    /\$(?:set|inc|unset|push|pull|addToSet|min|max|mul|rename|currentDate)\b/,
  );
  expect(seed).not.toMatch(
    /\.(?:replaceOne|findOneAndReplace|findOneAndUpdate|updateMany|deleteOne|deleteMany|drop)\s*\(/,
  );
});
