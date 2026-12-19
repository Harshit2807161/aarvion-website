"use client";

/**
 * Wires one gallery while its marker is attached; React runs the cleanup when the page is left,
 * and wires it again (marking the photo then on show) when the page is shown again.
 */
function wire(marker: HTMLElement | null) {
  // The marker's own gallery: a left product page stays in the DOM, hidden (Cache Components).
  const root = marker?.parentElement;
  const track = root?.querySelector<HTMLElement>(".gallery-track");
  if (!track) return;
  const thumbs = [...root!.querySelectorAll(".gallery-thumbs a")];
  const mark = (i: number) =>
    thumbs.forEach((a, n) =>
      n === i ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current"),
    );
  const onScroll = () => mark(Math.round(track.scrollLeft / track.clientWidth) || 0);
  const onClick = (e: Event) => {
    const i = thumbs.indexOf(e.currentTarget as Element);
    e.preventDefault();
    track.scrollLeft = i * track.clientWidth;
    mark(i);
  };
  onScroll();
  track.addEventListener("scroll", onScroll);
  thumbs.forEach((a) => a.addEventListener("click", onClick));
  return () => {
    track.removeEventListener("scroll", onScroll);
    thumbs.forEach((a) => a.removeEventListener("click", onClick));
  };
}

/**
 * Behaviour for the server-rendered thumbnail row of its parent Gallery, kept tiny (the product
 * page's first-load JS is a ratchet): it renders only a hidden marker. Without script each
 * thumbnail is a plain `#photo-<n>` link; with it a click scrolls only the photo track (the page
 * stays put and the URL keeps no hash; smooth unless motion is reduced, product.css), and
 * `aria-current` follows the photo on show, also after a swipe.
 */
export function GalleryThumbs() {
  return <span ref={wire} hidden />;
}
