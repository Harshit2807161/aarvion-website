import manifest from "../../../data/product-images.json";
import type { ProductImage } from "./schema.ts";

/**
 * The shared placeholder pack (`assets/products/placeholder/`), for a product added before its
 * photos exist. `pnpm images:sync` copies it into each placeholder product's own folder, so the
 * image manifest already names a served file for it: the first product on the placeholder lends
 * its photo and cutout (same bytes, same hash). Null when no product is on the placeholder any
 * more (every one swapped): then a photo-less create is refused as `image_missing`.
 */
const PACK = "assets/products/placeholder/pack.webp";
type Entry = {
  photos: { src: string; width: number; height: number; from: string }[];
  cutout: { src: string; width: number; height: number } | null;
};

export function placeholderImages(
  name: string,
): { images: ProductImage[]; cutout: ProductImage | null } | null {
  const entry = (Object.values(manifest) as Entry[]).find((e) => e.photos[0]?.from === PACK);
  if (!entry) return null;
  const { src, width, height } = entry.photos[0]!;
  return {
    images: [{ src, width, height, alt: `${name} pack, photo 1 of 1` }],
    cutout: entry.cutout ? { ...entry.cutout, alt: `${name} pack` } : null,
  };
}
