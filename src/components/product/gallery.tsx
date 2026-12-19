import Image from "next/image";
import type { ImageSource, ProductImage } from "@/server/catalogue/schema";
import { GalleryThumbs } from "./gallery-thumbs";

const WIN2AGE_CAPTION =
  "Photo shows the pack printed under Win2Age Pharma, Aarvion’s earlier marketing name.";

/**
 * The product photos: a scroll-snap track that works without script, with 64px thumbnail wells
 * (GalleryThumbs) as anchor links to each `figure#photo-<n>`. Each photo links to its full-size
 * file, so the small print on a pack can be read. The first photo is the page's LCP: eager, high
 * priority and explicitly sized, never a `preload` [C24]. The rest are lazy. Server-safe.
 */
export function Gallery({
  images,
  imageSource,
  name,
}: {
  images: readonly ProductImage[];
  imageSource: ImageSource;
  name: string;
}) {
  return (
    <div className="gallery">
      {/* A scroll container with no focusable child must itself be focusable, or a keyboard user
          cannot scroll it (axe scrollable-region-focusable). A single photo has nothing to scroll,
          so it is not a tab stop. */}
      <div
        className="gallery-track"
        role="group"
        aria-label={`${name} photos`}
        tabIndex={images.length > 1 ? 0 : undefined}
      >
        {images.map((image, i) => (
          <figure key={image.src} id={`photo-${i + 1}`}>
            <a href={image.src} aria-label={`${image.alt}, open full size`}>
              <Image
                src={image.src}
                alt={image.alt}
                width={image.width}
                height={image.height}
                sizes="(max-width: 960px) 100vw, 640px"
                quality={85}
                loading={i === 0 ? "eager" : "lazy"}
                fetchPriority={i === 0 ? "high" : undefined}
              />
            </a>
          </figure>
        ))}
      </div>
      {images.length > 1 && (
        <ul className="gallery-thumbs">
          {images.map((image, i) => (
            <li key={image.src}>
              <a
                href={`#photo-${i + 1}`}
                aria-label={`Show photo ${i + 1} of ${images.length}`}
                aria-current={i === 0 ? "true" : undefined}
              >
                <Image src={image.src} alt="" width={64} height={64} sizes="64px" loading="lazy" />
              </a>
            </li>
          ))}
        </ul>
      )}
      {images.length > 1 && <GalleryThumbs />}
      {imageSource === "win2age" && <p className="gallery-note">{WIN2AGE_CAPTION}</p>}
    </div>
  );
}
