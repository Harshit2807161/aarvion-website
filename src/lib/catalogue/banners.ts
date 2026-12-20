import type { IconName } from "@/components/base/icon";
import { ROUTES } from "@/config/routes";
import type { PublicProduct } from "@/server/catalogue/queries";

/** One home banner slide: a scene raster with live copy over it (v2 brief, home section 3). */
export type BannerSlide = {
  id: "sacuwin" | "eye" | "rx" | "delivery";
  /** Slugs of every pack the scene shows; the slide shows only while all of them are live. */
  needs: string[];
  title: string;
  line: string;
  cta: { label: string; href: string; icon: IconName };
  alt: string;
  /** The slide's short name in its dot's label, "Slide n: <dot>". */
  dot: string;
  /** The 1792 × 588 desktop master; next/image derives the smaller widths from it. */
  desktop: { src: string; width: 1792; height: 588 };
  /** The 840 × 472 phone crop, served through the picture's (max-width: 719px) source. */
  phone: { src: string; width: 840; height: 472 };
};

/**
 * The first 8 hex digits of each raster's SHA-256, which end its file name: a changed picture gets a
 * new address, so no browser, CDN or image optimiser can go on serving the old one. Printed by
 * scripts/composite_store_banners.py; `banners.test.ts` checks them against the files.
 */
const HASHES: Record<BannerSlide["id"], { desktop: string; phone: string }> = {
  sacuwin: { desktop: "8345d5bd", phone: "906da435" },
  eye: { desktop: "e131adca", phone: "19e803d8" },
  rx: { desktop: "fad8151a", phone: "9a5c4cbd" },
  delivery: { desktop: "410c850f", phone: "471ef09d" },
};

/** The two rasters of a scene in public/banners/ (provenance: assets/banners/provenance/). */
const art = (id: BannerSlide["id"]) => ({
  desktop: {
    src: `/banners/${id}-1792-${HASHES[id].desktop}.webp`,
    width: 1792,
    height: 588,
  } as const,
  phone: { src: `/banners/${id}-m-${HASHES[id].phone}.webp`, width: 840, height: 472 } as const,
});

/**
 * The delivery slide's payment line. The v2 brief says "Pay online or cash on delivery.", but
 * the store makes no online-payment claim while `onlinePayments` is off (as the footer does).
 */
export function deliveryLine(onlinePayments: boolean): string {
  return onlinePayments ? "Pay online or cash on delivery." : "Cash on delivery available.";
}

/** Every slide in its full order, copy verbatim from the v2 brief and index.src.html 61–118. */
export const BANNER_SLIDES: readonly BannerSlide[] = [
  {
    id: "sacuwin",
    needs: ["sacuwin-50", "sacuwin-100", "sacuwin-200"],
    title: "Sacuwin 50, 100 and 200",
    line: "Sacubitril and valsartan tablets in genuine Aarvion packs, delivered free.",
    cta: { label: "Shop Sacuwin", href: "#heart-care", icon: "arrow" },
    alt: "Sacuwin 50, 100 and 200 packs on green and white pedestals, misty hills behind",
    dot: "Sacuwin",
    ...art("sacuwin"),
  },
  {
    id: "eye",
    needs: ["hyloage", "hyloage-pg", "sysnet-ultra"],
    title: "Eye drops, delivered to your door",
    line: "Hyloage, Hyloage-PG and Sysnet Ultra.",
    cta: { label: "Shop eye care", href: "#eye-care", icon: "arrow" },
    alt: "Hyloage and Hyloage-PG eye drop packs on a stone pedestal, Sysnet Ultra on a taller one behind",
    dot: "Eye drops",
    ...art("eye"),
  },
  {
    id: "rx",
    needs: [],
    title: "Upload your prescription",
    line: "A pharmacist checks it before your order is packed.",
    cta: { label: "Upload prescription", href: ROUTES.uploadRx, icon: "upload" },
    alt: "A blank prescription sheet, a phone and a pen on a sunlit desk",
    dot: "Upload your prescription",
    ...art("rx"),
  },
  {
    id: "delivery",
    needs: [],
    title: "Free delivery anywhere in India",
    line: deliveryLine(false), // `bannerSlides` sets it
    cta: { label: "Browse all medicines", href: "#medicines", icon: "arrow" },
    alt: "A parcel tied with a green band waiting at a front door",
    dot: "Free delivery",
    ...art("delivery"),
  },
];

/**
 * The slides to show for the live catalogue, in order (plan ruling "Banner fallback"). A slide
 * shows only while every pack it names is in `products` (the public catalogue: active, in a live
 * category); prescription and delivery always show. Every slide shows only the owner's own
 * Aarvion pack photos; without the Sacuwin slide prescription leads and eye moves last.
 * The first slide returned is the page's LCP image.
 */
export function bannerSlides(
  products: readonly Pick<PublicProduct, "slug">[],
  { onlinePayments }: { onlinePayments: boolean },
): BannerSlide[] {
  const live = new Set(products.map((p) => p.slug));
  const shown = BANNER_SLIDES.filter((s) => s.needs.every((slug) => live.has(slug))).map((s) =>
    s.id === "delivery" ? { ...s, line: deliveryLine(onlinePayments) } : s,
  );
  const order: BannerSlide["id"][] = shown.some((s) => s.id === "sacuwin")
    ? ["sacuwin", "eye", "rx", "delivery"]
    : ["rx", "delivery", "eye"];
  return order.flatMap((id) => shown.filter((s) => s.id === id));
}
