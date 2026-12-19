"use client";

import Image from "next/image";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import type { ProductImage } from "@/server/catalogue/schema";

/**
 * The thumbnail row under the photo track. Without script each is a plain `#photo-<n>` link; with
 * it a click scrolls only the track (the page stays where it is, and the URL keeps no hash), and
 * the thumbnail of the photo on show carries `aria-current`, also after a swipe.
 */
export function GalleryThumbs({ images }: { images: readonly ProductImage[] }) {
  const [current, setCurrent] = useState(0);
  const ref = useRef<HTMLUListElement>(null);
  const track = () => ref.current?.parentElement?.querySelector<HTMLElement>(".gallery-track");

  useEffect(() => {
    const el = track();
    if (!el) return;
    const onScroll = () => setCurrent(Math.round(el.scrollLeft / (el.clientWidth || 1)));
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  function show(e: MouseEvent<HTMLAnchorElement>, i: number) {
    const el = track();
    if (!el) return;
    e.preventDefault();
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ left: i * el.clientWidth, behavior: still ? "auto" : "smooth" });
    setCurrent(i);
  }

  return (
    <ul className="gallery-thumbs" ref={ref}>
      {images.map((image, i) => (
        <li key={image.src}>
          <a
            href={`#photo-${i + 1}`}
            aria-label={`Show photo ${i + 1} of ${images.length}`}
            aria-current={i === current ? "true" : undefined}
            onClick={(e) => show(e, i)}
          >
            <Image src={image.src} alt="" width={64} height={64} sizes="64px" loading="lazy" />
          </a>
        </li>
      ))}
    </ul>
  );
}
