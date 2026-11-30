import { globSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/**
 * Every write to `orders` goes through the store (`src/server/orders/orders.ts`), which bumps
 * `rev`, so a conditional write on `{ _id, status, rev }` can trust it. Any other file in `src/`
 * or `scripts/` that names the collection and calls a write method fails here, later order
 * modules in `src/server/orders/` included: write through a store function instead, or add the
 * file to `ALLOWED` only with a review that every write `$inc`s `rev`. Tests are not scanned:
 * they write raw documents on purpose, to stage races.
 */
const ALLOWED: readonly string[] = [];

const root = resolve(fileURLToPath(import.meta.url), "../../../..");
const NAMES_ORDERS = /ORDERS_COLLECTION|collection(?:<[^>]*>)?\(\s*["'`]orders["'`]\s*\)/;
const WRITES =
  /\.(?:updateOne|updateMany|findOneAndUpdate|findOneAndReplace|replaceOne|insertOne|insertMany|bulkWrite|deleteOne|deleteMany|findOneAndDelete)\s*\(/;

function writesOrders(src: string): boolean {
  return NAMES_ORDERS.test(src) && WRITES.test(src);
}

it("detects a write to the orders collection by constant or by name", () => {
  expect(writesOrders("db.collection(ORDERS_COLLECTION).updateOne({}, {});")).toBe(true);
  expect(writesOrders('db.collection<OrderDoc>("orders").insertMany([]);')).toBe(true);
  expect(writesOrders("db.collection('orders').replaceOne({}, {});")).toBe(true);
  expect(writesOrders('db.collection("orders").find({});')).toBe(false);
  expect(writesOrders('db.collection("carts").updateOne({}, {});')).toBe(false);
});

/** The only file exempt from the scan: the store itself. */
const STORE = "src/server/orders/orders.ts";

/** The files, of those given, that write `orders` without being the store or allowed. */
function violations(files: readonly { path: string; src: string }[]): string[] {
  return files
    .filter((f) => f.path !== STORE && !ALLOWED.includes(f.path) && writesOrders(f.src))
    .map((f) => f.path);
}

it("exempts only the store: a write from any other file fails, in src/server/orders/ too", () => {
  const write = "db.collection(ORDERS_COLLECTION).updateOne({ _id }, { $set: { x: 1 } });";
  expect(
    violations([
      { path: STORE, src: write },
      { path: "src/server/orders/refunds.ts", src: write },
      { path: "src/server/orders/payment.ts", src: write },
      { path: "src/app/api/orders/route.ts", src: write },
      { path: "scripts/fix-orders.ts", src: write },
    ]),
  ).toEqual([
    "src/server/orders/refunds.ts",
    "src/server/orders/payment.ts",
    "src/app/api/orders/route.ts",
    "scripts/fix-orders.ts",
  ]);
});

it("no file but the store writes to the orders collection", () => {
  const files = globSync(["src/**/*.{ts,tsx}", "scripts/**/*.{ts,mjs}"], { cwd: root })
    .filter((f) => !/\.test\.tsx?$/.test(f))
    .map((f) => ({
      path: relative(root, resolve(root, f)),
      src: readFileSync(resolve(root, f), "utf8"),
    }));
  expect(files.some((f) => f.path === STORE)).toBe(true);
  expect(violations(files)).toEqual([]);
});
