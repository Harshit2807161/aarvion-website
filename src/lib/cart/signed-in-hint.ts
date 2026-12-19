import { CART_SIGNED_IN_HINT_KEY } from "./cart";

/**
 * Sets or clears the signed-in hint that `cartStore.isPending` reads on the next page load; blocked
 * storage just skips it. Its own module, imported only by lazy code (`user-mode.ts`, `CartSync`),
 * so writing the hint costs no first-load JS.
 */
export function setSignedInHint(on: boolean): void {
  try {
    if (on) localStorage.setItem(CART_SIGNED_IN_HINT_KEY, "1");
    else localStorage.removeItem(CART_SIGNED_IN_HINT_KEY);
  } catch {}
}
