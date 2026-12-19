import { CART_LIMITS } from "@/lib/cart/cart";

/**
 * The cart sentences spoken by more than one surface: the product-page stepper (`CartControl`),
 * the cart line (`CartLineItem`, through `CART_COPY`), `CartSync`'s issues and the header pill. One source, so an
 * owner-approved wording change cannot drift between them. `CartControl` is first-load, so these
 * already ship with every page; keep this module to the shared sentences only.
 */
export const CART_SENTENCES = {
  productLimit: (name: string) => `You can order up to ${CART_LIMITS.perProduct} packs of ${name}.`,
  orderLimit: `An order can hold up to ${CART_LIMITS.perOrder} packs.`,
  inCart: (name: string, qty: number) => `${name}: ${qty} in cart`,
  removed: (name: string) => `${name} removed from cart`,
  // NEW (fix PR A): said when Add to cart is pressed while a signed-in cart is still loading.
  loading: "Your cart is still loading. Try again in a moment.",
  // NEW (owner approval needed): said by the header pill when the drawer takes over 300 ms to open.
  opening: "Opening cart…",
} as const;
