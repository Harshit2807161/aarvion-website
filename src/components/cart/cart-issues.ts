import { CART_LIMITS } from "@/lib/cart/cart";
import type { CartIssue } from "@/lib/cart/store";
import { CART_SENTENCES } from "./cart-sentences";

/** What the shopper hears (awaiting owner approval, like every new customer string). Lazy with this module. */
export const COPY = {
  removed: "A medicine in your cart is no longer available, so it was removed.",
  trimmed: "Your cart was full, so some packs weren’t added.",
  syncFailed: "We couldn’t update your cart. Check your connection and try again.",
  notFound: "That medicine isn’t available right now.",
  productLimit: `You can order up to ${CART_LIMITS.perProduct} packs of one medicine.`,
  orderLimit: CART_SENTENCES.orderLimit,
  // NEW: awaiting owner approval. The server cart is kept, so "cleared" would be untrue (Phase P ruling).
  signedOut: "You’ve been signed out. Sign in again to see your cart.",
} as const;

/** The sentence for an issue: `CartSync` speaks it, a waiting Checkout also shows it. */
export function issueSentence(issue: CartIssue): string {
  switch (issue.kind) {
    case "removed":
      return COPY.removed;
    case "trimmed":
      return COPY.trimmed;
    case "sync_failed":
      return COPY.syncFailed;
    case "signed_out":
      return COPY.signedOut;
    case "refused":
      if (issue.error === "product_limit") return COPY.productLimit;
      return issue.error === "order_limit" ? COPY.orderLimit : COPY.notFound;
  }
}
