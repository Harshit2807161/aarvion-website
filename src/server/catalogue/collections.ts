import { registerIndexes } from "../db/indexes.ts";

export const PRODUCTS_COLLECTION = "products";
export const CATEGORIES_COLLECTION = "categories";
/** One record per catalogue migration: the conflicts an operator accepted (`--accept`). */
export const CATALOGUE_MIGRATIONS_COLLECTION = "catalogue_migrations";

registerIndexes(PRODUCTS_COLLECTION, [{ key: { slug: 1 }, name: "slug_unique", unique: true }]);
registerIndexes(CATEGORIES_COLLECTION, [{ key: { slug: 1 }, name: "slug_unique", unique: true }]);
registerIndexes(PRODUCTS_COLLECTION, [
  { key: { category: 1, active: 1, sortOrder: 1 }, name: "category_active_sortOrder" },
  { key: { familySlug: 1, active: 1 }, name: "familySlug_active" },
]);
// No indexes: read by _id; registered so the data inventory sees it.
registerIndexes(CATALOGUE_MIGRATIONS_COLLECTION, []);
