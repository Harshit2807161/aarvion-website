import { PREPAID_PERCENT_OFF } from "@/server/catalogue/cart-totals";

/**
 * Customer-facing strings of the checkout shell (O14). Verbatim from the design prototype
 * (checkout.html and flows.js) except the entries marked NEW, which the brief does not fix and
 * which wait for owner approval like every new customer string. The address step's section is
 * `address` (O15), the prescription step's `rx` (O16), and the payment and review steps' `pay` and
 * `review` (O17).
 */
export const CHECKOUT_COPY = {
  title: "Checkout",
  back: "Back to cart",
  secure: "Secure checkout",
  railLabel: "Checkout steps",
  // NEW: said after the label of a completed step on the rail (screen readers only).
  railDone: "done",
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
  /**
   * The address step (O15). Labels, the hint, the buttons, the "required" and the name, mobile and
   * pincode messages are verbatim from the prototype (checkout.html, flows.js); the entries
   * marked NEW wait for owner approval.
   */
  address: {
    legend: "Saved addresses",
    defaultTag: "Default",
    add: "Add a new address",
    formTitle: "New address",
    deliver: "Deliver to this address",
    save: "Save and deliver here",
    cancel: "Cancel",
    saved: "Address saved.",
    change: "Change",
    changeFor: "delivery address",
    label: {
      name: "Full name",
      mobile: "Mobile number",
      line1: "Flat, house no., building",
      line2: "Area, street, sector",
      landmark: "Landmark (optional)",
      pincode: "Pincode",
      city: "City or town",
      state: "State or union territory",
      makeDefault: "Make this my default address",
    },
    pincodeHint: "Delivery is free to any valid pincode in India.",
    choose: "Choose one",
    states: "States",
    territories: "Union territories",
    required: {
      name: "Enter the name of the person receiving the order.",
      mobile: "Enter a mobile number the courier can call.",
      line1: "Enter the flat, house number or building.",
      line2: "Enter the area, street or sector.",
      pincode: "Enter the 6-digit pincode.",
      city: "Enter the city or town.",
      state: "Choose the state or union territory.",
    },
    invalidName: "Enter the full name, at least 2 letters.",
    invalidMobile: "Enter a 10-digit mobile number that starts with 6, 7, 8 or 9.",
    pincodeZero: "Pincodes don’t start with 0. Check the number.",
    invalidPincode: "Enter a 6-digit pincode, like 110092.",
    // NEW (awaiting owner approval): everything below.
    saving: "Saving…",
    tooLong: (max: number) => `Use ${max} characters or fewer.`,
    badChars: "Remove any characters that can’t be printed, such as invisible ones.",
    limit: "You have 10 saved addresses, the most we keep. Choose one of them.",
    rateLimited: (sec?: number) => {
      const min = sec === undefined ? null : Math.max(1, Math.ceil(sec / 60));
      const wait = min === null ? "a few minutes" : min === 1 ? "1 minute" : `${min} minutes`;
      return `You’ve saved addresses too often. Try again in ${wait}.`;
    },
    signedOut: "You’re signed out. Sign in again, then save the address.",
    signIn: "Sign in",
    rejected: "Some of what you entered wasn’t accepted. Check each field and try again.",
    forbidden: "We couldn’t save that from this page. Reload the page and try again.",
    failed: "We couldn’t save that address. Check your connection and try again.",
  },
  /**
   * The prescription step (O16). The lede, the mode labels, the group legends, "From order", the
   * "ordered" day, "Use this prescription", the expired reason and the pending reason are verbatim
   * from the prototype (checkout.html); the status tags and the "uploaded" lines are R7's
   * (`RX_PAGE_COPY`). The entries marked NEW wait for owner approval.
   */
  rx: {
    modeLegend: "Where is your prescription?",
    modeSaved: "Saved",
    modeUpload: "Upload new",
    modePast: "Past order",
    savedLegend: "Your saved prescriptions",
    pastLegend: "Prescriptions from past orders",
    ledeStart: "Your order has ",
    count: (n: number) => `${n} prescription ${n === 1 ? "medicine" : "medicines"}`,
    ledeEnd: ". A pharmacist checks that the prescription covers each one before we pack.",
    fromOrder: "From order",
    ordered: (day: string) => `ordered ${day}`,
    use: "Use this prescription",
    expiredWhy: "Prescriptions stay valid for 6 months from their date.",
    staleWhy:
      "You uploaded this 180 days ago or more and it was never checked. Upload a newer one.",
    pendingWhy: "You can use it now. The pharmacist finishes the check with this order.",
    changeFor: "prescription",
    // NEW (awaiting owner approval): everything below.
    // Same words as R6's `RX_COPY.sentFor`, which first-load code may not import.
    sent: (name: string) => `Prescription for ${name} sent for review.`,
    rejectedWhy: "We couldn’t accept this prescription.",
    formLoading: "Loading the upload form…",
    formFailed: "We couldn’t load the upload form. Check your connection and try again.",
  },
  /**
   * The payment step (O17). Verbatim from the prototype (checkout.html, flows.js `payText`) except
   * the entry marked NEW. `limit` and `total` are formatted rupees ("₹5,000").
   */
  pay: {
    legend: "How do you want to pay?",
    online: "Pay online",
    // NEW (awaiting owner approval): the offer and both amounts, shown before a method is chosen.
    onlineOffer: (amount: string) => `${PREPAID_PERCENT_OFF}% off, you pay ${amount}`,
    youPay: (amount: string) => `You pay ${amount}`,
    onlineText: "UPI, debit or credit card, or netbanking, through Razorpay.",
    onlineWhy:
      "If the pharmacist can’t approve your prescription, the full amount goes back to the account you paid from.",
    cod: "Cash on delivery",
    codText: (limit: string) =>
      `Pay in cash when the order reaches you. Available for orders up to ${limit}.`,
    codOverStart: "Not available for this order: its total is ",
    codOverEnd: (limit: string) => `, above the ${limit} limit. Pay online, or remove some packs.`,
    continue: "Continue to review",
    changeFor: "payment",
    /** The done step's summary and the review row: the method in bold, then for online its means. */
    onlineMeans: ": UPI, card or netbanking through Razorpay",
    // NEW (awaiting owner approval).
    codOnlyOver: (limit: string, total: string) =>
      `Cash on delivery is available for orders up to ${limit}. This order is ${total}; remove some packs to place it.`,
  },
  /**
   * The review step (O17). Verbatim from the prototype (checkout.html, flows.js) except the
   * entries marked NEW.
   */
  review: {
    deliverTo: "Deliver to",
    prescription: "Prescription",
    payment: "Payment",
    changeFor: ["delivery address", "prescription", "payment"],
    total: "Total payable",
    totalNote: "Inclusive of all taxes · free delivery",
    place: "Place order",
    placing: "Placing your order…",
    opening: "Opening Razorpay…",
    note: "We confirm your order once a pharmacist has checked your prescription against this order.",
    noteRefund: " If it can’t be approved, we cancel the order and refund anything you paid.",
    // NEW (awaiting owner approval): everything below.
    priceChanged: (total: string) =>
      `A price or a pack was updated, so nothing has been ordered yet. The total is ${total}. Check it and place the order again.`,
    /** Under it, each line that changed, as it is now. */
    lineNow: (name: string, pack: string, price: string) => `${name}: ${pack}, ${price} a pack.`,
    /** Under them when paying online: the lines are pack prices, the total has the discount. */
    linesBeforeOnline: `These pack prices are before the ${PREPAID_PERCENT_OFF}% off for paying online. The total includes it.`,
    rxProblem:
      "The prescription you chose can’t be used for this order. Choose another or upload a new one.",
    gateway: "We couldn’t start the payment just now. Try again in a minute.",
    tooOften: "You’ve tried to place an order too many times. Try again in an hour.",
    signedOut: "You’re signed out. Sign in again, then place the order.",
    failed: "We couldn’t place your order. Check your connection and try again.",
    // NEW: an earlier unpaid order of this cart turned out to be paid (it took the cart).
    earlierPaid:
      "Your earlier order for this cart has just been paid, so there is nothing to pay again.",
    earlierPaidLink: (number: string) => `See order ${number}`,
    /** Same words as the cart's notice (cart-sync.tsx), already listed for approval. */
    removed: "A medicine in your cart is no longer available, so it was removed.",
  },
} as const;
