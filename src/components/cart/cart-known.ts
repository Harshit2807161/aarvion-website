import type { KnownProduct } from "./cart-page-parts";

/** The id of the JSON data block `withStoreChrome` renders: the cached catalogue's name and Rx flag per slug. */
export const CART_KNOWN_ID = "cart-known";

/** Reads that block (the cart drawer's names for rows not priced yet); empty when it is missing or unreadable. */
export function readKnown(): Readonly<Record<string, KnownProduct>> {
  try {
    return JSON.parse(document.getElementById(CART_KNOWN_ID)?.textContent || "{}");
  } catch {
    return {};
  }
}
