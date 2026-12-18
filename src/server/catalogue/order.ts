// Pure: client components may import this module at runtime (Global Constraints), so it
// takes only types from the server modules.
import type { PublicProduct } from "./queries.ts";
import type { Category } from "./schema.ts";

type Variant = Pick<PublicProduct, "variantLabel" | "name">;

const byNumber = (x: number, y: number) => (x === y ? 0 : x < y ? -1 : 1);

/** The numbers of a variant label in order: "50/1000" gives [50, 1000], "0.3" [0.3], "R40" []. */
function variantNumbers(p: Variant): number[] {
  return p.variantLabel === null || !/^\d/.test(p.variantLabel)
    ? []
    : (p.variantLabel.match(/\d+(?:\.\d+)?/g) ?? []).map(Number);
}

/**
 * Variants by the numbers of their label, compared in turn (50 < 100 < 200; 50/500 < 50/1000;
 * a shorter label first when the rest ties); a label that does not start with a number, or none,
 * last; then by name.
 */
export function compareVariants(a: Variant, b: Variant): number {
  const x = variantNumbers(a);
  const y = variantNumbers(b);
  if ((x.length === 0) !== (y.length === 0)) return x.length === 0 ? 1 : -1;
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] !== y[i]) return x[i]! - y[i]!;
  }
  if (x.length !== y.length) return x.length - y.length;
  return a.name.localeCompare(b.name);
}

/**
 * Shelf order for rails, category pages and search: category `sortOrder`, then families by
 * their lowest product `sortOrder`, then `compareVariants`. Returns a new array.
 */
export function orderForShelf(
  products: PublicProduct[],
  categories: readonly Category[],
): PublicProduct[] {
  const categoryRank = new Map<string, number>(categories.map((c) => [c.slug, c.sortOrder]));
  const familyKey = (p: PublicProduct) => `${p.category}/${p.familySlug}`;
  const familyRank = new Map<string, number>();
  for (const p of products) {
    const key = familyKey(p);
    familyRank.set(key, Math.min(familyRank.get(key) ?? Infinity, p.sortOrder));
  }
  // Not toSorted(): it is missing in Firefox 111-114, which Next 16 still targets, unpolyfilled.
  return [...products].sort(
    (a, b) =>
      byNumber(
        categoryRank.get(a.category) ?? Infinity,
        categoryRank.get(b.category) ?? Infinity,
      ) ||
      byNumber(familyRank.get(familyKey(a))!, familyRank.get(familyKey(b))!) ||
      a.familySlug.localeCompare(b.familySlug) ||
      compareVariants(a, b),
  );
}
