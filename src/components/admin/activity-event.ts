/**
 * Whether a pointerdown, keydown or wheel event is the person at the keyboard, so it may reset the
 * idle clock and send the session keep-alive. An auto-repeated key (`repeat`: a key held down or
 * stuck under a book) and an event a script dispatched (`!isTrusted`) are not: either would keep
 * an unattended session alive until its 12-hour cap (D24 re-review N1).
 */
export function isPersonActivity(e: Event): boolean {
  if (!e.isTrusted) return false;
  return !(e.type === "keydown" && (e as KeyboardEvent).repeat);
}
