/**
 * The order page's words (prototype order.html and flows.js `initOrder`). A string from the
 * prototype is used as written; one marked NEW is not in the prototype and awaits owner approval
 * (docs/owner/copy-approvals.md, "Phase O: the order page (O18)"). Nothing about online payment,
 * refunds, UPI or cards appears for a cash-on-delivery order: the payment and refund strings are
 * only reached for a prepaid one.
 */
import type { StatusTone } from "@/components/base/badge";
import type { CancelReason } from "@/server/orders/rules";
import type { OrderStatus } from "@/server/orders/status";
import type { OrderView } from "@/server/orders/view";

/** Said to a customer whose prepaid order was cancelled before the payment was confirmed. */
const MAYBE_PAID =
  "If a payment has already been taken, it goes back to the account you paid from in 5–7 working days.";

export const ORDER_COPY = {
  title: "Your order",
  /** The band's back link (the prototype's "All orders"). */
  back: "All orders",
  // NEW: shown while the order loads.
  loading: "Loading your order…",
  // NEW: the order does not exist, or is not this customer's (the API answers 404 for both).
  notFound: "We couldn’t find this order.",
  notFoundLink: "See your orders",
  // NEW: a 401.
  signIn: "Sign in to see your order.",
  signInLink: "Sign in",
  // NEW: the load failed (network, a 5xx).
  failed: "We couldn’t load your order. Check your connection and try again.",
  retry: "Try again",

  orderNumber: "Order number",
  packs: (n: number) => `${n} ${n === 1 ? "pack" : "packs"}`,

  /** The headline and the line under it, by what the order is waiting for. */
  head: {
    // Prototype (`review`), with "They" given its subject (fix PR A, V2 m12). The prototype's "We’ll text and email you when…" sentence is
    // `notifyClause`, said only for the channels the customer has; with none, `subNoMessage` stands.
    rx: {
      title: "We’re checking your prescription",
      sub: "A pharmacist is checking that your prescription covers each medicine.",
      subNoMessage: "When your order is approved, we pack your medicines.",
    },
    // NEW: placed, no prescription to check.
    placed: {
      title: "We’ve got your order",
      sub: "We’ll confirm it shortly, then pack your medicines.",
    },
    // NEW: pending_payment, the customer has not paid (or the page cannot tell).
    awaitingPayment: {
      title: "Waiting for your payment",
      sub: "Your order is saved. Pay to place it: an order that is not paid within 60 minutes is cancelled.",
    },
    // NEW (build D4): pending_payment on a rejected prescription, while its payment is checked.
    rxRejectedUnpaid: {
      title: "Prescription not approved",
      sub: "We couldn’t approve the prescription for this order, so it can’t be paid for. We’ll cancel it once we’ve checked its payment.",
    },
    // NEW (fix PR A, V2 m2): pending_payment and still unpaid on the server after this tab opened
    // the gateway. It never says no money was taken: a UPI payment approved after the window
    // closed is captured later (webhook, reconcile), so the line says what then happens to it.
    payFailed: {
      title: "Your payment didn’t go through",
      sub: "If money left your account, it will be applied to this order or refunded. To pay now, use Pay now: an order that is not paid within 60 minutes is cancelled.",
    },
    // NEW: pending_payment with a payment sent from this tab that the server has not confirmed.
    confirming: {
      title: "Confirming your payment",
      sub: "We’re waiting for the payment to be confirmed. This can take a few minutes. You don’t need to pay again.",
    },
    // NEW: confirmed, packed.
    confirmed: { title: "Order confirmed", sub: "Your order is approved. We pack it next." },
    packed: { title: "Packed", sub: "Your order is packed and will ship soon." },
    // Prototype.
    shipped: {
      title: "Your order is on its way",
      sub: (when: string | null, courier: string | null) =>
        `Shipped${when ? ` on ${when}` : ""}${courier ? ` with ${courier}` : ""}. Track it below.`,
    },
    // Prototype, without its invoice clause (no invoice exists yet).
    delivered: { title: "Delivered", sub: (when: string) => `Delivered on ${when}.` },
    // NEW (final check): after the delivered line, once a return is approved. No amount of cash
    // unless staff recorded it as collected.
    returned: {
      lead: "Your return is approved.",
      // "due": the gateway may have refused the refund until staff act, so never "under way".
      refunding: (amount: string) => `A refund of ${amount} to the account you paid from is due.`,
      refunded: (amount: string) => `We refunded ${amount} to the account you paid from.`,
      cashDue: (amount: string) => `We will hand back the ${amount} you paid in cash.`,
      cashDueUnrecorded: "We will hand back any cash you paid on delivery.",
      cashBack: "Your cash has been handed back.",
    },
    // NEW (held-order wording): an upload never reaches a placed order, so none is asked for.
    hold: {
      title: "Your order is on hold",
      sub: "We have a question about your prescription. Nothing has been sent.",
    },
    cancelled: {
      title: "Order cancelled",
      // Prototype, prepaid.
      refunding: (amount: string) =>
        `${amount} is on its way back to the account you paid from. It takes 5–7 working days.`,
      refunded: (amount: string) =>
        `We refunded ${amount} to the account you paid from. It can take 5–7 working days to show there.`,
      // NEW (build D4): said before the money sentence when a rejected prescription cancelled it.
      rxRejected: "We couldn’t approve the prescription for this order.",
      // NEW: cash on delivery only. A prepaid order whose payment is not confirmed paid never says
      // this: a payment may have been taken (unconfirmed, or a late UPI one), so it says `maybePaid`.
      nothingCharged: "Nothing was charged.",
      // NEW: a prepaid order cancelled before the payment was confirmed (the cancel dialog's wording).
      maybePaid: MAYBE_PAID,
    },
  },
  /** A short confirmation that the page just moved (spoken once). NEW. */
  paid: "Payment confirmed. Your order is placed.",

  status: {
    heading: "Order status",
    steps: {
      placed: "Order placed",
      // NEW: the first step while an online order waits for its payment.
      awaitingPayment: "Waiting for payment",
      rx: "Pharmacist checking this order",
      rxApproved: "Approved for this order",
      rxHold: "On hold: a question about your prescription",
      confirmed: "Order confirmed",
      packed: "Packed",
      shipped: "Shipped",
      delivered: "Delivered",
      cancelledByYou: "Cancelled by you",
      // NEW: cancelled by the system or staff.
      cancelled: "Cancelled",
    },
    notYet: ", not yet",
    // NEW (screen readers only): the step the order is at now. The server's `current` step is the
    // one in progress, not one reached, so it keeps its plain title and is not said to be done.
    inProgress: ", in progress",
    rxChecking: "A pharmacist is checking your prescription against this order.",
    rxHoldText: "Contact customer care to settle it.",
    // NEW (build D4): the rx and cancelled steps of an order a rejected prescription cancelled.
    rxRejected: "Prescription not approved",
    // NEW: the one step of an unpaid order on a rejected prescription (never "to pay").
    checkingPayment: "Checking its payment",
    cannotPay: "This order can’t be paid for.",
    rxRejectedWhy: "We couldn’t approve the prescription, so the order was cancelled.",
    validUntil: (day: string) => `Valid until ${day}.`,
    paidOnline: (amount: string) => `Paid ${amount} online`,
    cod: (amount: string) => `Cash on delivery, ${amount}`,
    // NEW: the step text while an online order waits.
    unpaid: (amount: string) => `${amount} to pay online`,
    stopped: "Stopped when the order was cancelled.",
    reason: (label: string) => `Reason: ${label}.`,
    // NEW: the system cancelled an unpaid order.
    notPaid: "The payment was not completed in time.",
    // NEW: a newer order from the same cart replaced an unpaid one.
    superseded: "Replaced by a newer order",
    // NEW (D24 I2): staff cancelled a packed order because an item was out of stock.
    outOfStock: "An item ran out of stock before the order could ship.",
    // NEW (D24 I2): the courier could not deliver a shipped order and returned it (RTO).
    returnedToSender: "The courier could not deliver the order and returned it to us.",
    track: "Track shipment",
    trackingNo: "Tracking link",
  },

  /** Prototype status tags on the panel head ("Awaiting payment", "Confirmed" and "Packed" are NEW). */
  statusLabel: {
    pending_payment: "Awaiting payment",
    placed: "Pharmacist check",
    on_hold: "On hold",
    confirmed: "Confirmed",
    packed: "Packed",
    shipped: "Shipped",
    delivered: "Delivered",
    cancelled: "Cancelled",
  },
  items: "Items",
  /** The order list at /account/orders (O19). Prototype rows; the entries marked NEW await owner approval. */
  list: {
    title: "Your orders",
    // NEW: shown while the list loads.
    loading: "Loading your orders…",
    // NEW: signed out.
    signInTitle: "Sign in to see your orders",
    signIn: "Sign in",
    // NEW: nothing placed yet.
    emptyTitle: "No orders yet",
    browse: "Browse medicines",
    // NEW: the list could not be read.
    failed: "We couldn’t load your orders. Check your connection and try again.",
    retry: "Try again",
    // NEW: the list holds the 50 most recent orders and older ones exist.
    capped: "Showing your 50 most recent orders",
    // Prototype.
    placed: (day: string) => `Placed ${day}`,
  },
  /** Prototype: the line's price and quantity, partly for screen readers. */
  line: { mrp: "MRP ", youPay: ", you pay ", qty: "Qty" },
  /** The aside's accessible name (prototype). */
  details: "Order details",
  payment: {
    heading: "Payment",
    // NEW (final check): the total's name once nothing is left to pay ("Total payable" until then).
    amountPaid: "Amount paid",
    orderTotal: "Order total",
    cod: "Cash on delivery",
    // The online tags are not in the prototype (the brief's words); "Confirming payment" and
    // "Payment not confirmed" are NEW as well.
    paid: "Paid online",
    awaiting: "Awaiting payment",
    confirming: "Confirming payment",
    refunding: "Refund in progress",
    refunded: "Refunded",
    // A prepaid order cancelled before its payment was confirmed: money may have been taken.
    notConfirmed: "Payment not confirmed",
    // Prototype, with the UPI claim generalised (the order does not record the method).
    paidNote: "Paid online through Razorpay.",
    // Prototype's refund sentence, shown while a pharmacist can still refuse the order.
    paidRefundNote: " If the pharmacist can’t approve this order, you get a full refund.",
    // Prototype.
    codNote: (amount: string) => `Cash on delivery. Keep ${amount} ready for the courier.`,
    // NEW (fix PR A, V3 M1): a delivered cash-on-delivery order whose cash staff have recorded.
    paidCash: "Paid in cash",
    paidCashNote: (amount: string) => `You paid ${amount} in cash on delivery.`,
    // NEW
    unpaidNote: "Not paid yet. Pay now to place the order.",
    confirmingNote: "The payment was sent. We’re waiting for the gateway to confirm it.",
  },
  address: { heading: "Delivery address", mobile: "Mobile" },
  rx: {
    heading: "Prescription",
    patient: "Patient:",
    // Prototype.
    matching: "A pharmacist is matching it to this order.",
    // NEW (final check): the approval was withdrawn after it counted for this order.
    approvedHere: "Approved for this order",
    withdrawn: "We approved this prescription for this order and later withdrew the approval.",
    notAffected: "This order is not affected, but the prescription can’t be used for new orders.",
    noNewOrders: "The prescription can’t be used for new orders.",
    // NEW: an order with no prescription to show.
    none: "No prescription needed",
  },

  actions: {
    cancel: "Cancel order",
    // Prototype.
    cancelWhy: "You can cancel until the order is packed.",
    shippedWhy: "This order has shipped, so it can’t be cancelled now.",
    // NEW (fix PR A, V2 m3): a packed order has no Cancel; say why and where to get help.
    packedWhy: "This order is packed, so it can’t be cancelled now.",
    help: "Contact us for help",
    reorder: "Re-order",
    // NEW: the busy label while a re-order is sent.
    reordering: "Adding to your cart…",
    pay: "Pay now",
    paying: "Opening Razorpay…",
    // NEW: Pay now could not open the payment.
    payFailed: "We couldn’t open the payment. Try again in a moment.",
    notPayable: "This order can’t be paid now. We’ve refreshed it.",
    // NEW: re-order results.
    reordered: "Added to your cart.",
    viewCart: "View cart",
    reorderTrimmed: "Some packs did not fit: one order holds up to 20 packs.",
    reorderRemoved: "A medicine that is no longer sold was not added.",
    reorderFailed: "We couldn’t add these to your cart. Try again.",
    // Prototype hold note and its actions.
    uploadRx: "Upload a new prescription",
    // NEW: check again while a payment is confirming.
    checkAgain: "Check again",
  },
  hold: {
    // NEW (held-order wording): what really settles a hold, and what happens if nothing does.
    lead: "We have a question about your prescription.",
    contact: "Contact customer care with your order number.",
    /** `when` is the instant staff see too; null only for an old order with no recorded hold time. */
    ends: (when: string | null, paid: boolean) =>
      `If it is not settled ${when ? `by ${when}` : "within 7 days"}, the order is cancelled${paid ? " and your payment is refunded in full" : ""}.`,
    again: "You can also order again with a new prescription.",
    contactLink: "Contact customer care",
  },

  /** NEW (build D4): the note on an order a rejected prescription cancelled. */
  rxRejected: {
    lead: "We couldn’t approve your prescription, so this order is cancelled.",
    again: "To order again, upload a new prescription, then use Re-order on this page.",
  },

  cancel: {
    title: "Cancel this order?",
    // NEW: the dialog's close button label.
    keepClose: "Keep the order and close",
    // Prototype: the lead sentence, then what happens to the money.
    lead: "You can cancel until the order is packed.",
    refund: (amount: string) =>
      ` ${amount} goes back to the account you paid from in 5–7 working days.`,
    nothingCharged: " Nothing has been charged.",
    // NEW: prepaid and not confirmed paid (the same sentence the cancelled order's page says).
    maybePaid: ` ${MAYBE_PAID}`,
    why: "Why are you cancelling?",
    // NEW
    chooseReason: "Choose a reason to cancel.",
    more: "Tell us more",
    optional: "(optional)",
    submit: "Cancel order",
    // NEW: the busy label.
    submitting: "Cancelling…",
    keep: "Keep order",
    // NEW
    notCancellable:
      "This order is already being packed, so it can’t be cancelled here. Contact us for help.",
    // NEW: an unpaid order whose payment the gateway could not be asked about (nothing changed).
    checkingPayment: "We’re checking your payment. Please try again in a few minutes.",
    // NEW: the payment came through as the customer cancelled: the order is placed, not cancelled.
    paymentReceived:
      "Your payment has just come through, so your order is placed. You can still cancel it for a full refund.",
    failed: "We couldn’t cancel the order. Try again.",
    done: "Order cancelled.",
    doneRefund: " Your refund has started.",
  },
} as const;

/**
 * An online order left unpaid on a rejected prescription (the gateway could not be asked when it
 * was rejected): it can't be paid for and is about to be cancelled, so nothing may ask for money.
 */
export const unpaidRejected = (o: Pick<OrderView, "status" | "rx">): boolean =>
  o.status === "pending_payment" && o.rx?.status === "rejected";

/**
 * Cancelled after a revoked approval had held it: the timeline has it confirmed, then its
 * prescription rejected. It never shipped, so the approval never counted for anything sent.
 */
export const endedRevoked = (o: Pick<OrderView, "status" | "timeline">): boolean =>
  o.status === "cancelled" &&
  o.timeline.some((s) => s.key === "confirmed") &&
  o.timeline.some((s) => s.key === "rx" && s.rx === "rejected");

/**
 * A rejected prescription is why the order was cancelled: at once (`prescription_rejected`, owner
 * 2026-12-19), or when the hold of a revoked approval ended. Never for a cancel someone else chose.
 */
export const rxRejectedCancel = (o: Pick<OrderView, "status" | "timeline" | "cancel">): boolean =>
  o.status === "cancelled" &&
  (o.cancel?.reason === "prescription_rejected" ||
    (o.cancel?.reason === "prescription_not_approved" && endedRevoked(o)));

/** The tag's colour for each status, on the order page's status panel and in the order list. */
export const STATUS_TONE: Record<OrderStatus, StatusTone> = {
  pending_payment: "wait",
  placed: "wait",
  on_hold: "hold",
  confirmed: "ok",
  packed: "ok",
  shipped: "ok",
  delivered: "done",
  cancelled: "off",
};

/**
 * The prototype's "We’ll text and email you when your order is approved, then pack your medicines."
 * for the channels the customer has verified (curly apostrophe, as the prototype's web copy), or
 * `null` when they have none: then the page promises no message.
 */
export function notifyClause(n: { sms: boolean; email: boolean }): string | null {
  const how = n.sms && n.email ? "text and email" : n.sms ? "text" : n.email ? "email" : null;
  return how ? `We’ll ${how} you when your order is approved, then pack your medicines.` : null;
}

/** The five reasons in prototype order, with the prototype's labels. */
export const CANCEL_REASON_LABELS: Record<CancelReason, string> = {
  ordered_by_mistake: "I ordered by mistake",
  change_items: "I need to change items or quantities",
  change_address: "I need a different delivery address",
  prescription_changed: "My doctor changed the prescription",
  other: "Something else",
};
