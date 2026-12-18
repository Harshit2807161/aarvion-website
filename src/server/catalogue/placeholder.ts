import type { ProductImage } from "./schema.ts";

/**
 * The shared placeholder pack, for a product added before its photos exist. Its two files are
 * committed once under `public/catalogue/placeholder/`, named by content hash, outside
 * `public/products/` so `pnpm images:sync` (which writes and deletes only there) never touches
 * them and no product's own photo swap can remove them. They are the same bytes as
 * `assets/products/placeholder/` (the seed's placeholder products keep their own copies).
 * Dimensions are constants: `placeholder.test.ts` checks them against the files.
 */
export const PLACEHOLDER_PACK = {
  src: "/catalogue/placeholder/a3922f95.webp",
  width: 1500,
  height: 1500,
};
export const PLACEHOLDER_CUTOUT = {
  src: "/catalogue/placeholder/cutout-2f435697.webp",
  width: 900,
  height: 526,
};

export function placeholderImages(name: string): { images: ProductImage[]; cutout: ProductImage } {
  return {
    images: [{ ...PLACEHOLDER_PACK, alt: `${name} pack, photo 1 of 1` }],
    cutout: { ...PLACEHOLDER_CUTOUT, alt: `${name} pack` },
  };
}
