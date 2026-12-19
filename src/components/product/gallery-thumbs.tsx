"use client";

import { useEffect } from "react";

/**
 * Behaviour for the server-rendered thumbnail row of the page's one Gallery, kept tiny (the
 * product page's first-load JS is a ratchet): it renders nothing. Without script each thumbnail
 * is a plain `#photo-<n>` link; with it a click scrolls only the photo track (the page stays put
 * and the URL keeps no hash; smooth unless motion is reduced, product.css), and `aria-current`
 * follows the photo on show, also after a swipe.
 */
export function GalleryThumbs() {
  useEffect(() => {
    const track = document.querySelector<HTMLElement>(".gallery-track");
    const thumbs = [...document.querySelectorAll(".gallery-thumbs a")];
    if (!track) return;
    const mark = (i: number) =>
      thumbs.forEach((a, n) =>
        n === i ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current"),
      );
    const onScroll = () => mark(Math.round(track.scrollLeft / track.clientWidth));
    const onClick = (e: Event) => {
      const i = thumbs.indexOf(e.currentTarget as Element);
      e.preventDefault();
      track.scrollLeft = i * track.clientWidth;
      mark(i);
    };
    track.addEventListener("scroll", onScroll);
    thumbs.forEach((a) => a.addEventListener("click", onClick));
    return () => {
      track.removeEventListener("scroll", onScroll);
      thumbs.forEach((a) => a.removeEventListener("click", onClick));
    };
  }, []);
  return null;
}
