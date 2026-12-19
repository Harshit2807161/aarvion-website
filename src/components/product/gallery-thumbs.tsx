"use client";

import { useEffect, useRef } from "react";

/**
 * Behaviour for the server-rendered thumbnail row (Gallery), kept to a few hundred bytes of
 * first-load JS: it renders only a hidden marker. Without script each thumbnail is a plain
 * `#photo-<n>` link; with it a click scrolls only the photo track (the page stays put and the URL
 * keeps no hash), and `aria-current` follows the photo on show, also after a swipe.
 */
export function GalleryThumbs() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const gallery = ref.current?.closest(".gallery");
    const track = gallery?.querySelector<HTMLElement>(".gallery-track");
    const thumbs = [...(gallery?.querySelectorAll<HTMLAnchorElement>(".gallery-thumbs a") ?? [])];
    if (!track || thumbs.length === 0) return;
    const mark = (i: number) =>
      thumbs.forEach((a, n) =>
        n === i ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current"),
      );
    const onScroll = () => mark(Math.round(track.scrollLeft / (track.clientWidth || 1)));
    const onClick = (e: MouseEvent) => {
      const i = thumbs.indexOf(e.currentTarget as HTMLAnchorElement);
      e.preventDefault();
      const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      track.scrollTo({ left: i * track.clientWidth, behavior: still ? "auto" : "smooth" });
      mark(i);
    };
    track.addEventListener("scroll", onScroll, { passive: true });
    thumbs.forEach((a) => a.addEventListener("click", onClick));
    return () => {
      track.removeEventListener("scroll", onScroll);
      thumbs.forEach((a) => a.removeEventListener("click", onClick));
    };
  }, []);
  return <span ref={ref} hidden />;
}
