import { matchesTokens, normaliseSearchText, queryTokens } from "@/server/catalogue/search";
import { saleUnit } from "@/server/catalogue/pricing";
import type { PublicProduct } from "@/server/catalogue/queries";
import type { ProductImage } from "@/server/catalogue/schema";
import { fullComposition, strengthTokens, pocketImage, type PocketProduct } from "./display";
import { packDisplay } from "./pack";

/** What the header search shows per hit. Deliberately small: no raw composition, no notes. */
export type SearchResult = {
  slug: string;
  name: string;
  /** The whole composition as printed (fullComposition). */
  salt: string;
  /** The pack line (packDisplay). */
  pack: string;
  /** The catalogue's own label and MRP, per strip or bottle: the UI prices the pack from them. */
  packLabel: string;
  mrpPaise: number;
  /** Our price for one pack as sold. */
  pricePaise: number;
  image: ProductImage | null;
  /**
   * Only on a typo match: the name is close to the query, not a match for it. It may be a
   * different medicine, so the search says so and never opens it on Enter alone.
   */
  approximate?: true;
};

/** Builds one search hit; the price always comes from saleUnit. */
export function toSearchResult(p: PocketProduct | PublicProduct): SearchResult {
  return {
    slug: p.slug,
    name: p.name,
    salt: fullComposition(p.composition),
    pack: packDisplay(p),
    packLabel: p.packLabel,
    mrpPaise: p.mrpPaise,
    pricePaise: saleUnit(p).unitPaise,
    image: pocketImage(p),
  };
}

export const SEARCH_LIMIT = { limit: 60, windowMs: 60_000 } as const;
export const MAX_RESULTS = 20;
export const STRENGTH_RE = /^\d{1,6}$/;

/**
 * The search filter, pure: products (already in shelf order) whose name, family or composition
 * match every query token and, when `strength` is given, whose variant label has it as a whole
 * number ("5" does not match "50"). No query and no strength give no hits. At most MAX_RESULTS.
 */
export function searchProducts(
  products: PublicProduct[],
  q: string,
  strength: string | null,
): SearchResult[] {
  const tokens = queryTokens(q);
  if (tokens.length === 0 && strength === null) return [];
  const hasStrength = (p: PublicProduct) =>
    strength === null || strengthTokens(p.variantLabel).includes(strength);
  const hits = products.filter((p) => matchesTokens(p, tokens) && hasStrength(p));
  if (hits.length > 0) return hits.slice(0, MAX_RESULTS).map(toSearchResult);
  // Only when the exact search finds nothing: a brand one typo away ("sacuwn", "hyloge").
  return products
    .filter((p) => nearMatch(p, tokens) && hasStrength(p))
    .slice(0, MAX_RESULTS)
    .map((p) => ({ ...toSearchResult(p), approximate: true }));
}

/** Typo fallback only for words this long: shorter ones are one edit from too many brands. */
const TYPO_MIN_LENGTH = 4;

/**
 * A product near a query: every token either matches as the exact search does, or (four letters
 * or more) is one edit from the brand, the first word of the name ("sacuwin" in "Sacuwin 100").
 * Deterministic and literal, like the exact search: no token becomes a regex.
 */
function nearMatch(p: PublicProduct, tokens: string[]): boolean {
  const brand = normaliseSearchText(p.name).split(" ")[0] ?? "";
  return tokens.every(
    (t) => matchesTokens(p, [t]) || (t.length >= TYPO_MIN_LENGTH && withinOneEdit(t, brand)),
  );
}

/**
 * Whether `a` becomes `b` with at most one edit: a substitution, an insertion, a deletion or a
 * swap of two neighbouring letters ("scauwin" for "sacuwin").
 */
export function withinOneEdit(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (i === a.length && i === b.length) return true;
  const rest = (x: string, y: string) => a.slice(i + x.length) === b.slice(i + y.length);
  if (a.length === b.length)
    return rest("x", "x") || (a[i] === b[i + 1] && a[i + 1] === b[i] && rest("xx", "xx"));
  return a.length > b.length ? rest("x", "") : rest("", "x");
}
