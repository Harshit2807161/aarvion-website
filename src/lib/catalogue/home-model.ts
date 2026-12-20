import { orderForShelf } from "@/server/catalogue/order";
import type { PublicProduct } from "@/server/catalogue/queries";
import type { Category, CategorySlug } from "@/server/catalogue/schema";
import type { ProductImage } from "@/server/catalogue/schema";
import { categoryAnchor, pocketImage, shortName } from "./display";

// What the home page's "Shop by category" bento needs, computed from the cached catalogue reads.
// Pure and client-safe: only `catalogue/order` is imported at runtime from src/server.

export type HomeModel = {
  /** The live categories that have products, in sortOrder, each in shelf order. */
  groups: { category: Category; products: PublicProduct[] }[];
  /** Categories marked coming soon, in sortOrder. */
  comingSoon: Category[];
  /** Every product in the live groups. */
  total: number;
  /** True when every product needs a prescription (the home's note may then say "All N"). */
  allRx: boolean;
};

export function homeModel(products: PublicProduct[], categories: readonly Category[]): HomeModel {
  const bySort = [...categories].sort((a, b) => a.sortOrder - b.sortOrder);
  const live = bySort.filter((c) => c.status === "live");
  const shelf = orderForShelf(products, live);
  const groups = live
    .map((category) => ({ category, products: shelf.filter((p) => p.category === category.slug) }))
    .filter((g) => g.products.length > 0);
  const all = groups.flatMap((g) => g.products);
  return {
    groups,
    comingSoon: bySort.filter((c) => c.status === "coming_soon"),
    total: all.length,
    allRx: all.every((p) => p.rxRequired),
  };
}

/**
 * Which grid cell each category takes and which products draw its art (slugs, back to front).
 * The key order is the tile order. The classes are the cells in src/styles/bento.css.
 */
export const BENTO_LAYOUT = {
  cardiology: { tile: "tile-cardio", art: ["bemptor-r40", "sacuwin-200", "sacuwin-100"] },
  ophthalmology: { tile: "tile-eye", art: ["sysnet-ultra", "hyloage-pg", "hyloage"] },
  diabetology: { tile: "tile-diab", art: ["vildage-m-50-500"] },
  respiratory: { tile: "tile-resp", art: ["mucohelp"] },
  gastroenterology: { tile: "tile-more", art: ["qraft"] },
  orthopaedics: { tile: "tile-more", art: ["imecal-xt"] },
  urology: { tile: "tile-more", art: ["silonice-d8"] },
} as const satisfies Partial<Record<CategorySlug, { tile: string; art: readonly string[] }>>;

/** Tile art is decorative (alt ""), so it carries no alt text. */
type TileImage = Pick<ProductImage, "src" | "width" | "height">;

/**
 * The Eye care tile's packs, squared up: their photos were taken from above, so the cartons lean
 * (owner, 2026-12-19). Made from the cutout named in `from` by scripts/composite_store_banners.py;
 * the file names end in a content hash, as the banners' do.
 */
export const TILE_ART: Readonly<Record<string, TileImage & { from: string }>> = {
  "sysnet-ultra": {
    src: "/tiles/sysnet-ultra-upright-3ff99454.webp",
    width: 391,
    height: 420,
    from: "/products/sysnet-ultra/cutout-0d2f6619.webp",
  },
  "hyloage-pg": {
    src: "/tiles/hyloage-pg-upright-d19fda24.webp",
    width: 459,
    height: 420,
    from: "/products/hyloage-pg/cutout-bd026e8e.webp",
  },
  hyloage: {
    src: "/tiles/hyloage-upright-7ed7e2aa.webp",
    width: 489,
    height: 420,
    from: "/products/hyloage/cutout-474047b0.webp",
  },
};

/** A pack as its tile draws it: the upright picture, unless staff have since changed the photo it came from. */
export function tileImage(p: Pick<PublicProduct, "slug" | "cutout" | "images">): TileImage {
  const upright = TILE_ART[p.slug];
  return upright && p.cutout?.src === upright.from ? upright : pocketImage(p);
}

export type BentoTile = {
  category: Category;
  tile: string;
  art: PublicProduct[];
  /** Products in the category (the tile's "5 medicines"). */
  count: number;
  /** The two large tiles' list. */
  list: string;
  /** The small tiles' list, beside a pack and so kept short; null on the two large ones. */
  brands: TileBrands | null;
};

/** The tiles with room for a longer list. */
const LARGE_TILES: readonly string[] = ["tile-cardio", "tile-eye"];

/** How many of the 4 columns each `tile-more` cell spans, for a row of 1 to 4 of them. */
const MORE_SPANS: Record<number, readonly number[]> = {
  1: [4],
  2: [2, 2],
  3: [1, 1, 2],
  4: [1, 1, 1, 1],
};

/**
 * [C26] The tiles: BENTO_LAYOUT's categories in its key order, then any other live category by
 * sortOrder as a plain `tile-more` cell with no art. Art slugs missing from the group are skipped.
 * The four fixed cells fill the first two rows; the `tile-more` cells flow into rows of up to four
 * below them, each with a `tile-span-N` class so a row is always full.
 */
export function bentoTiles(model: HomeModel): BentoTile[] {
  const layout: Record<string, { tile: string; art: readonly string[] } | undefined> = BENTO_LAYOUT;
  const known = Object.keys(BENTO_LAYOUT);
  const rank = (slug: string) => {
    const i = known.indexOf(slug);
    return i === -1 ? known.length : i;
  };
  return model.groups
    .map((g, i) => ({ g, i }))
    .sort((a, b) => rank(a.g.category.slug) - rank(b.g.category.slug) || a.i - b.i)
    .map(({ g: { category, products } }) => {
      const spec = layout[category.slug];
      const art = (spec?.art ?? []).flatMap((slug) => products.find((p) => p.slug === slug) ?? []);
      return {
        category,
        tile: spec?.tile ?? "tile-more",
        art,
        count: products.length,
        list: tileList(products),
        brands: spec && LARGE_TILES.includes(spec.tile) ? null : tileBrands(products),
      };
    })
    .map((t, _i, all) => {
      if (t.tile !== "tile-more") return t;
      const more = all.filter((x) => x.tile === "tile-more");
      const k = more.indexOf(t);
      const rowStart = k - (k % 4);
      const inRow = Math.min(4, more.length - rowStart);
      return { ...t, tile: `tile-more tile-span-${MORE_SPANS[inRow]![k - rowStart]}` };
    });
}

/** "a", "a and b", "a, b and c". */
const andList = (xs: string[]) =>
  xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;

/** "Sacuwin" when every name of a strength family is `${base} ${variantLabel}`, else "". */
function familyBase(family: PublicProduct[]): string {
  const [first] = family;
  const label = first?.variantLabel;
  const base = first && label ? first.name.slice(0, -(label.length + 1)) : "";
  return family.length > 1 && family.every((p) => p.name === `${base} ${p.variantLabel}`)
    ? base
    : "";
}

/** A family as one phrase: "Sacuwin 50, 100 and 200" when its names share a base. */
function familyPhrase(family: PublicProduct[]): string {
  const base = familyBase(family);
  if (!base) return family.map((p) => shortName(p.name)).join(", ");
  return `${base} ${andList(family.map((p) => p.variantLabel!))}`;
}

/** The products grouped by `familySlug`, in shelf order. */
function familiesOf(products: PublicProduct[]): PublicProduct[][] {
  const index = new Map<string, PublicProduct[]>();
  for (const p of products) index.set(p.familySlug, [...(index.get(p.familySlug) ?? []), p]);
  return [...index.values()];
}

/** How many families a bento tile names before it says how many products are left. */
export const TILE_LIST_FAMILIES = 4;

/**
 * The products in shelf order, as the tile's one-line list: brand names without " Eye Drops",
 * each strength family collapsed ("Sacuwin 50, 100 and 200"); after `maxFamilies` families the
 * rest is counted ("… and 21 more"), so a long shelf does not run over the tile's art.
 */
export function tileList(products: PublicProduct[], maxFamilies = TILE_LIST_FAMILIES): string {
  const families = familiesOf(products);
  const named = families.slice(0, maxFamilies);
  const rest = families.slice(maxFamilies).reduce((n, f) => n + f.length, 0);
  const list = named.map(familyPhrase).join(", ");
  return rest > 0 ? `${list} and ${rest} more` : list;
}

export type TileBrands = { names: string[]; more: boolean };

/**
 * A small tile's list: its first two brands, without strengths or the dosage form, and whether there
 * are more ("Vildage-M, Glyciwin-M1 and more"). The count of medicines stands above it, so the rest is
 * not counted again (owner, 2026-12-19: the longer lists ran over the packs).
 */
export function tileBrands(products: PublicProduct[]): TileBrands {
  const families = familiesOf(products);
  const brand = (f: PublicProduct[]) =>
    familyBase(f) || shortName(f[0]!.name).replace(/ Oral Suspension$/, "");
  return { names: families.slice(0, 2).map(brand), more: families.length > 2 };
}

/** How far (px) each rail rises into place as it scrolls in; the rails take them in turn. */
export const RAIL_RISES = [80, 110, 90] as const;

export type Rail = {
  /** The section id and the anchor the category links target (`categoryAnchor(name)`). */
  id: string;
  title: string;
  categories: Category[];
  products: PublicProduct[];
  /** `--rise`, from RAIL_RISES. */
  rise: number;
  /** The shared rail of single-product groups, which has the "another medicine?" card beside it. */
  aside: boolean;
  /** Anchors of the other categories on a shared rail, so their links still land on it. */
  extraIds: string[];
};

/** "Diabetes care" + "Respiratory care" give "Diabetes and respiratory care". */
function sharedTitle(names: string[]): string {
  if (names.length === 1) return names[0]!;
  if (names.length > 2) return "More medicines";
  const [first, last] = names.map((n) => n.replace(/ care$/, ""));
  return `${first} and ${last!.toLowerCase()} care`;
}

/**
 * [C3] The rails: each category with two or more products is its own rail, then every
 * single-product category shares one last rail with the aside card. `rise` cycles RAIL_RISES.
 */
export function railPlan(model: HomeModel): Rail[] {
  const own = model.groups.filter((g) => g.products.length > 1);
  const single = model.groups.filter((g) => g.products.length === 1);
  const rails = own.map((g): Omit<Rail, "rise"> => ({
    id: categoryAnchor(g.category.name),
    title: g.category.name,
    categories: [g.category],
    products: g.products,
    aside: false,
    extraIds: [],
  }));
  if (single.length > 0) {
    const anchors = single.map((g) => categoryAnchor(g.category.name));
    rails.push({
      id: anchors[0]!,
      title: sharedTitle(single.map((g) => g.category.name)),
      categories: single.map((g) => g.category),
      products: single.flatMap((g) => g.products),
      aside: true,
      extraIds: anchors.slice(1),
    });
  }
  return rails.map((r, i) => ({ ...r, rise: RAIL_RISES[i % RAIL_RISES.length]! }));
}
