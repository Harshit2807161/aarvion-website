/**
 * Customer-facing strings of the checkout shell (O14). Verbatim from the design prototype
 * (checkout.html and flows.js) except the entries marked NEW, which the brief does not fix and
 * which wait for owner approval like every new customer string. The address, prescription and
 * payment steps add their own sections here (O15 to O17).
 */
export const CHECKOUT_COPY = {
  title: "Checkout",
  back: "Back to cart",
  secure: "Secure checkout",
  railLabel: "Checkout steps",
  /** The rail's labels, then the section headings under them. */
  rail: ["Address", "Prescription", "Payment", "Review"],
  headings: ["Delivery address", "Prescription", "Payment", "Review and place order"],
  summaryTitle: "Order summary",
  editCart: "Edit cart",
  emptyTitle: "Your cart is empty",
  pack: "pack",
  packs: "packs",
  // NEW (awaiting owner approval): everything below.
  noRx: "No prescription needed",
  stepOf: (n: number, heading: string) => `Step ${n} of 4: ${heading}`,
  loading: "Loading your checkout…",
  signInTitle: "Sign in to check out",
  signInBody: "Your cart and saved addresses are private to your account.",
  signIn: "Sign in",
  emptyBody: "Add a medicine to your cart, then come back to check out.",
  toCart: "Go to your cart",
  loadFailed: "We couldn’t load your checkout. Check your connection and try again.",
  retry: "Try again",
} as const;
