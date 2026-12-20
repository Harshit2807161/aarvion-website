import type { CatalogueMigration, ProductChange } from "./migrate.ts";

const photos = (slug: string, oldHero: string): ProductChange => ({
  slug,
  group: "photos",
  when: { "images.0.src": `/products/${slug}/${oldHero}.webp` },
});

/**
 * The owner's product list of 2026-12-17 (docs/catalogue.md): for a database seeded from the
 * doctor-card catalogue (11 products), the changes to the products and categories it already
 * holds. The 41 new products are inserted by the seed step of `catalogue:migrate`. Each `when` is
 * the old seed's value; a product's photos are matched by their old hero.
 */
export const XLSX_2026_12_17: CatalogueMigration = {
  id: "catalogue-xlsx-2026-12-17",
  products: [
    // Not in the list: off the shelf, never deleted (orders may name it).
    { slug: "bemptor-180", group: "active", when: { active: true } },
    { slug: "bemptor-180", group: "notes", when: { internalNotes: null } },
    // MRPs the list changed.
    { slug: "bemptor-r40", group: "mrp", when: { mrpPaise: 63000, mrpSource: "pack-back-panel" } },
    {
      slug: "vildage-m-50-500",
      group: "mrp",
      when: { mrpPaise: 18500, mrpSource: "pack-back-panel" },
    },
    {
      slug: "sysnet-ultra",
      group: "mrp",
      when: { mrpPaise: 41600, mrpSource: "pack-back-panel" },
    },
    // The list omits the preservative the Win2Age pack listed (flagged for the owner).
    {
      slug: "sysnet-ultra",
      group: "composition",
      when: {
        composition: [
          { ingredient: "Polyethylene Glycol 400", strength: "0.4% w/v" },
          { ingredient: "Propylene Glycol", strength: "0.3% w/v" },
          { ingredient: "Stabilized Oxychloro Complex (preservative)", strength: "0.005% w/v" },
        ],
      },
    },
    // The owner's Aarvion pack photos.
    photos("bemptor-r40", "8657f2a7"),
    photos("sacuwin-50", "3771d974"),
    photos("sacuwin-100", "fae06596"),
    photos("sacuwin-200", "32a3d032"),
    photos("vildage-m-50-500", "65be6b30"),
    photos("hyloage", "0b17dcc0"),
    photos("sysnet-ultra", "ef837e4b"),
    photos("mucohelp", "18c4ee1e"),
    // Internal notes the list and the photos answered or changed.
    {
      slug: "bemptor-r40",
      group: "notes",
      when: { internalNotes: "MRP print is tiny; read as 630 (OCR said 650). Confirm." },
    },
    {
      slug: "vildage-m-50-500",
      group: "notes",
      when: {
        internalNotes:
          "Only the 50/500 strength is photographed. 50/1000 is listed in docs/missing-products.md.",
      },
    },
    {
      slug: "sysnet-ultra",
      group: "notes",
      when: {
        internalNotes: "Manufacturer name only partly legible (Kerala GIDC address). Confirm.",
      },
    },
    {
      slug: "mucohelp",
      group: "notes",
      when: {
        internalNotes:
          "Probable match: same composition and Win2Age marketer, but no photo shows the product name. Only back/side panels exist. Confirm.",
      },
    },
  ],
  categories: [
    { slug: "gastroenterology", from: "coming_soon", to: "live" },
    { slug: "orthopaedics", from: "coming_soon", to: "live" },
    { slug: "urology", from: "coming_soon", to: "live" },
  ],
};

/**
 * Only the owner's own photos on the site (owner, 2026-12-19): Caftop (an unbranded pack) and
 * Oloage-KT (a Win2Age-printed pack) are not in the owner's photo set, so they move to the shared
 * placeholder pack like the other products without a photo. Each `when` is the old seed's value.
 */
export const OWNER_PHOTOS_2026_12_19: CatalogueMigration = {
  id: "catalogue-owner-photos-2026-12-19",
  products: [
    photos("caftop", "01d64b76"),
    {
      slug: "caftop",
      group: "notes",
      when: { internalNotes: "Pack shows no Win2Age or Aarvion mark." },
    },
    photos("oloage-kt", "bbf57a70"),
    { slug: "oloage-kt", group: "notes", when: { internalNotes: null } },
  ],
  categories: [],
};

/**
 * Product facts read from 1mg's Aarvion listing on 2026-12-19 (docs/catalogue.md, "Flagged rows"):
 * the manufacturer of four products, whose notes now say where it came from and to confirm it
 * against a current pack. Each `when` is the old seed's value (no manufacturer, the old note).
 */
export const STORE_FACTS_2026_12_19: CatalogueMigration = {
  id: "catalogue-store-facts-2026-12-19",
  products: [
    { slug: "qcerin-50", group: "manufacturer", when: { manufacturer: null } },
    {
      slug: "qcerin-50",
      group: "notes",
      when: {
        internalNotes:
          "Flagged row: the list says Tablet; the pack photo says Diacerein Capsules IP 50 mg, so Capsule. Confirm with the owner.",
      },
    },
    { slug: "qraft", group: "manufacturer", when: { manufacturer: null } },
    {
      slug: "qraft",
      group: "notes",
      when: {
        internalNotes:
          "The list says Syrup; the pack photo says oral suspension. Sodium Bicarbonate has no unit in the list (133.5/5ml): read as mg. Confirm.",
      },
    },
    { slug: "natesure-plus", group: "manufacturer", when: { manufacturer: null } },
    {
      slug: "natesure-plus",
      group: "notes",
      when: { internalNotes: "Manufacturer not read: only the front of the pack is photographed." },
    },
    { slug: "hyloage-pg", group: "manufacturer", when: { manufacturer: null } },
    {
      slug: "hyloage-pg",
      group: "notes",
      when: { internalNotes: "Manufacturer not read: only the front of the pack is photographed." },
    },
  ],
  categories: [],
};

/**
 * Every catalogue migration, oldest first. `pnpm catalogue:migrate` runs them all after the seed's
 * inserts; each is a compare-and-set (see `migrate.ts`), so a migration that has already run is
 * reported as done. Add one when a change to `data/products.json` or `CATEGORY_LIST` must reach
 * databases that already hold the product or category; never remove one.
 */
export const CATALOGUE_MIGRATIONS: readonly CatalogueMigration[] = [
  XLSX_2026_12_17,
  OWNER_PHOTOS_2026_12_19,
  STORE_FACTS_2026_12_19,
];
