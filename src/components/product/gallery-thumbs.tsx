"use client";

/**
 * Wires the marker's own gallery: a left product page stays in the DOM, hidden (Cache Components).
 * React calls it again when a page is shown again, which marks the photo then on show. Handler
 * properties, not listeners: wiring twice is harmless, so there is nothing to clean up.
 */
function wire(marker: HTMLElement | null) {
  const root = marker?.parentElement;
  const track = root?.querySelector<HTMLElement>(".gallery-track");
  if (!track) return;
  const thumbs = root!.querySelectorAll<HTMLElement>(".gallery-thumbs a");
  const mark = (i: number) =>
    thumbs.forEach((a, n) =>
      n === i ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current"),
    );
  const follow = () => mark(Math.round(track.scrollLeft / track.clientWidth) || 0);
  track.onscroll = follow;
  thumbs.forEach((a, i) => {
    a.onclick = (e) => {
      e.preventDefault();
      track.scrollLeft = i * track.clientWidth;
      mark(i);
    };
  });
  follow();
}

/**
 * Behaviour for its parent Gallery's thumbnails, kept tiny (first-load JS is a ratchet). Without
 * script they are `#photo-<n>` links; with it a click scrolls only the photo track (no page jump,
 * no hash), and `aria-current` follows the photo on show, also after a swipe.
 */
export function GalleryThumbs() {
  return <span ref={wire} hidden />;
}
