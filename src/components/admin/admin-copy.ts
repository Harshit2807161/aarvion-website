/**
 * Every visible string of the admin frame (staff-facing, English). Later admin pages add their
 * own groups here. Strings taken from the prototype (design/prototype/admin) or the plan are
 * marked; the rest are written for this task and await owner approval, like the plan's other
 * staff copy.
 */
import type { StaffRole } from "@/server/auth/roles";

export const ADMIN_COPY = {
  skip: "Skip to content", // prototype
  brandRole: "Staff admin", // prototype
  homeLabel: "Aarvion Pharmaceuticals admin, dashboard", // prototype
  railLabel: "Aarvion admin", // prototype
  navLabel: "Primary", // prototype
  signOut: "Sign out", // plan
  signOutFailed: "Signing out did not finish, so you are still signed in. Try again.", // awaiting owner approval
  retry: "Try again", // awaiting owner approval
  roles: { pharmacist: "Pharmacist", operations: "Operations", admin: "Admin" } satisfies Record<
    StaffRole,
    string
  >, // prototype (its "ops" key is "operations" here)
  nav: {
    dashboard: "Dashboard",
    prescriptions: "Prescriptions",
    orders: "Orders",
    queues: "Queues",
    products: "Products",
    staff: "Staff",
  }, // prototype and plan
  gate: {
    loading: "Loading the staff admin…", // awaiting owner approval
    loadFailed: "The staff admin could not be loaded. Check your connection and try again.", // awaiting owner approval
    retry: "Try again", // awaiting owner approval
    signInTitle: "Sign in to the staff admin", // plan
    signInHelp: "Use the phone number or email on your staff account.", // awaiting owner approval
    signIn: "Sign in", // awaiting owner approval
    noAccess: "This account has no staff access.", // plan (awaiting owner approval)
    noAccessHelp: "If you should have access, ask an administrator to add you, then sign in again.", // awaiting owner approval
    backToStore: "Back to the store", // awaiting owner approval
  },
  idle: {
    title: "Still there?", // prototype
    warning: (clock: string) => `You will be signed out in ${clock} because of inactivity.`, // plan
    stay: "Stay signed in", // plan
    signOut: "Sign out", // plan
    expired: "You were signed out after 30 minutes without activity.", // plan (awaiting owner approval)
  },
  viewer: {
    title: "Prescription file", // plan
    loading: "Loading the prescription…", // awaiting owner approval
    rendering: "Drawing the pages…", // awaiting owner approval
    failed: "The prescription file could not be loaded. Check your connection and try again.", // awaiting owner approval
    unshown: "This file could not be shown. Ask the customer for a new upload.", // ruling (D16 fix round 1)
    notFound: "This prescription file was not found.", // awaiting owner approval
    rateLimited:
      "Too many prescription files were opened this hour. Wait a few minutes, then try again.", // awaiting owner approval
    truncated: (shown: number, total: number) => `Showing the first ${shown} of ${total} pages.`, // ruling (D16 fix round 1)
    zoomLabel: "Zoom", // awaiting owner approval
    fit: "Fit", // awaiting owner approval
    zoom100: "100%", // awaiting owner approval
    zoom200: "200%", // awaiting owner approval
  },
  notFound: {
    title: "Page not found", // awaiting owner approval
    body: "There is no admin page at this address. Check it for typing mistakes, or go back to the dashboard.", // awaiting owner approval
    back: "Back to the dashboard", // awaiting owner approval
  },
  // Dashboard (D15)
  dashboard: {
    title: "Dashboard", // prototype
    dateLine: (day: string) => `${day}.`, // awaiting owner approval (replaces the prototype's example-data line)
    refresh: "Refresh", // plan
    loadFailed: "The dashboard could not be loaded. Check your connection and try again.", // awaiting owner approval
    countsLabel: "Work waiting", // prototype
    rx: "Rx awaiting review", // plan
    confirm: "Orders to confirm", // awaiting owner approval
    pack: "Orders to pack", // plan
    ship: "Orders to ship", // plan
    todayLabel: "Today's orders", // plan
    split: (online: number, cod: number) => `${online} online, ${cod} COD`, // plan
    todayNote: "Counts every order placed today, including unpaid and cancelled ones.", // awaiting owner approval
    oldest: (age: string) => `Oldest waiting ${age}`, // prototype
    queueClear: "Queue is clear", // prototype
    rxTitle: "Prescriptions waiting longest", // plan
    rxOpen: "Open queue", // plan
    rxEmpty: "No prescriptions waiting.", // prototype
    packTitle: "Ready to pack", // plan
    packLabel: "Orders ready to pack", // prototype
    packOpen: "Open orders", // plan
    packEmpty: "Nothing to pack.", // prototype
    attention: "Needs attention", // plan
    attentionEmpty: "Nothing needs attention.", // awaiting owner approval
    queues: {
      mismatches: "Payment mismatches",
      checkBlocked: "Unpaid orders that cannot be checked",
      refundsBlocked: "Refunds blocked",
      codToCollect: "COD cash to collect",
      returnsOpen: "Open returns",
      deadNotifications: "Failed messages",
    }, // awaiting owner approval
    cols: {
      rx: "Rx",
      customer: "Customer",
      order: "Order",
      waiting: "Waiting",
      action: "Action",
      items: "Items",
      payment: "Payment",
      age: "Age",
    }, // prototype
    review: "Review", // prototype
    online: "Online", // prototype
    cod: "COD", // prototype
  },
  // Orders list and detail (D18)
  orders: {
    title: "Orders", // prototype
    sub: "Open an order for its timeline and the next allowed step.", // prototype
    refresh: "Refresh", // plan
    statusLabel: "Filter by order status", // prototype
    statuses: {
      all: "All",
      pending_payment: "Unpaid",
      placed: "Placed",
      on_hold: "On hold",
      confirmed: "To pack",
      packed: "To ship",
      shipped: "Shipped",
      delivered: "Delivered",
      cancelled: "Cancelled",
    }, // prototype (Unpaid is new, awaiting owner approval)
    statusChip: {
      pending_payment: "Awaiting payment",
      placed: "Placed",
      on_hold: "On hold",
      confirmed: "Confirmed",
      packed: "Packed",
      shipped: "Shipped",
      delivered: "Delivered",
      cancelled: "Cancelled",
    }, // prototype (Awaiting payment is new)
    searchLabel: "Order number", // awaiting owner approval (the prototype's box also searched names)
    searchPlaceholder: "AAR-2026-00041", // awaiting owner approval
    searchButton: "Find", // awaiting owner approval
    searchInvalid: "Enter the full order number, like AAR-2026-00041.", // awaiting owner approval
    paymentLabel: "Payment", // prototype
    paymentOptions: { all: "All", prepaid: "Online", cod: "COD" }, // prototype
    queueLabel: "Queue", // awaiting owner approval
    queueOptions: {
      all: "All",
      check_blocked: "Unpaid orders that cannot be checked",
      refund_blocked: "Refunds blocked",
      refund_pending: "Refunds waiting",
      cod_to_collect: "COD cash to collect",
      return_open: "Open returns",
    }, // awaiting owner approval
    tableLabel: "Orders, scrollable", // prototype
    cols: {
      order: "Order",
      customer: "Customer",
      items: "Items",
      total: "Total",
      payment: "Payment",
      rx: "Rx",
      status: "Status",
      age: "Age",
    }, // prototype
    online: "Online", // prototype
    cod: "COD", // prototype
    pay: {
      pending: "Unpaid",
      paid: "Paid",
      refund_pending: "Refund due",
      refunded: "Refunded",
      codDue: "To collect",
      codCollected: "Collected",
    }, // prototype (Unpaid is new)
    rx: {
      under_review: "Under review",
      approved: "Approved",
      rejected: "Rejected",
      expired: "Expired",
      none: "–",
    }, // prototype (Under review and Expired are new)
    empty: "No orders match.", // prototype
    emptyHint: "Clear a filter or the search to see more.", // prototype
    count: (n: number) => `Showing ${n} ${n === 1 ? "order" : "orders"}`, // awaiting owner approval
    more: "Load more orders", // awaiting owner approval
    loadFailed: "The orders could not be loaded. Check your connection and try again.", // awaiting owner approval
    loading: "Loading orders…", // awaiting owner approval
    // Detail
    back: "All orders", // awaiting owner approval
    placedOn: (when: string) => `Placed ${when}`, // prototype
    detailLoadFailed: "This order could not be loaded. Check your connection and try again.", // awaiting owner approval
    notFound: "There is no order with this number.", // awaiting owner approval
    working: "Working…", // awaiting owner approval
    nextSteps: "Next steps", // prototype ("Next step")
    noActions: "Nothing more to do on this order.", // awaiting owner approval
    needRole: "Operations or Admin role needed to change orders.", // prototype
    historyLabel: "Order history", // awaiting owner approval
    timelineTitle: "Status timeline", // prototype
    orderPlaced: "Order placed", // prototype
    steps: {
      placed: "Payment received",
      confirmed: "Confirmed",
      on_hold: "Put on hold",
      packed: "Packed",
      shipped: "Shipped",
      delivered: "Delivered",
      cancelled: "Cancelled",
      pending_payment: "Awaiting payment",
    }, // prototype (Payment received and Awaiting payment are new)
    actors: { customer: "Customer", staff: "Staff", system: "System" }, // awaiting owner approval
    reasons: {
      rx_query: "Prescription query",
      rx_rejected: "Prescription rejected",
      rx_revoked: "Prescription revoked",
      prescription_not_approved: "Prescription not approved",
      customer_request: "Customer asked to cancel",
      out_of_stock: "Out of stock",
      undeliverable: "Cannot deliver to this address",
      payment_not_completed: "Payment not completed",
      other: "Other",
    }, // awaiting owner approval
    holdEnds: (when: string) =>
      `If this is not resolved, the order is cancelled and refunded on ${when}.`, // awaiting owner approval
    itemsTitle: "Items", // prototype
    cols2: { medicine: "Medicine", qty: "Qty", amount: "Amount" }, // prototype
    totals: {
      mrp: "MRP total",
      discount: "Discount",
      delivery: "Delivery",
      free: "Free",
      total: "Total",
    }, // awaiting owner approval
    customerTitle: "Customer and address", // awaiting owner approval
    paymentTitle: "Payment and prescription", // prototype
    kv: {
      payment: "Payment",
      paidAt: "Paid",
      cash: "Cash",
      refund: "Refund",
      prescription: "Prescription",
      blocked: "Blocked",
      other: "Other orders",
    }, // prototype (rest awaiting owner approval)
    cashNotCollected: "Not collected yet", // awaiting owner approval
    cashCollected: (when: string) => `Collected ${when}`, // awaiting owner approval
    refundWords: {
      requested: "Refund requested",
      processed: "Refunded",
      retry: "Refund will be retried automatically",
      blocked: "Refund blocked: needs staff",
      waiting: "Refund waits while the order is on hold",
    }, // plan (awaiting owner approval)
    blockReasons: {
      amount_mismatch: "the gateway shows a different amount",
      already_refunded: "the payment is already refunded",
      rejected: "the gateway refused the refund",
      payments_disabled: "online payments are switched off",
    }, // awaiting owner approval
    queuesLink: "Open the queues", // awaiting owner approval
    checkBlocked: "The gateway could not be asked about this payment: needs staff.", // awaiting owner approval
    shipmentTitle: "Shipment", // prototype
    shipment: { courier: "Courier", awb: "AWB", tracking: "Tracking page" }, // prototype
    cancelTitle: "Cancellation", // awaiting owner approval
    cancelledBy: (who: string, why: string) => `Cancelled by ${who.toLowerCase()}: ${why}`, // awaiting owner approval
    returnTitle: "Return", // awaiting owner approval
    returnStatus: (s: string) => `Return ${s}`, // awaiting owner approval
    otherTitle: "Other orders from this customer", // awaiting owner approval
    duplicate: "Possible duplicate: same cart", // awaiting owner approval
    // Actions
    act: {
      confirm: "Confirm order",
      hold: "Put on hold",
      holdReason: "Reason: Prescription query",
      pack: "Mark packed",
      ship: "Ship order",
      deliver: "Mark delivered",
      cod_collected: "Mark cash collected",
      cancel: "Cancel order",
    }, // prototype (rest awaiting owner approval)
    shipForm: {
      courier: "Courier",
      courierHint: "Choose one or type another.",
      awb: "AWB",
      tracking: "Tracking link (https)",
      trackingHint: "The customer gets this link by SMS and email.", // prototype
      submit: "Mark shipped",
      back: "Not yet", // prototype
      couriers: ["Delhivery", "Blue Dart", "DTDC", "India Post", "Ekart"],
      courierBad: "Courier can use letters, numbers, spaces, dots, & and hyphens, up to 30.",
      awbMissing: "Enter the AWB.",
      awbBad: "AWB can use letters, numbers and hyphens, 4 to 30 once spaces are removed.",
      trackingBad: "The tracking link must start with https:// and be a plain web address.",
    }, // awaiting owner approval
    deliverForm: {
      legend: "Cash collected?", // plan
      yes: "Yes, cash collected",
      no: "No, not yet",
      choose: "Say whether the cash was collected.",
      submit: "Confirm delivery",
      back: "Not yet", // prototype
    }, // awaiting owner approval (legend from the plan)
    cancelForm: {
      reason: "Reason",
      note: "Note (optional)", // plan
      submit: "Cancel this order",
      back: "Keep this order",
      reasons: {
        customer_request: "Customer asked to cancel",
        out_of_stock: "Out of stock",
        undeliverable: "Cannot deliver to this address",
        prescription_not_approved: "Prescription not approved",
        payment_not_completed: "Payment not completed",
        other: "Other",
      },
    }, // awaiting owner approval
    done: {
      confirm: "Order confirmed.",
      hold: "Order put on hold.",
      pack: "Order marked as packed.",
      ship: "Order marked as shipped.",
      deliver: "Order marked as delivered.",
      cod_collected: "Cash recorded as collected.",
      cancel: "Order cancelled.",
    }, // awaiting owner approval
    errors: {
      stale: "This order changed while you were looking at it. Check it and try again.", // plan (awaiting owner approval)
      invalid_transition: "This order cannot take that step now. Check it and try again.",
      rx_not_valid: "The prescription on this order is not valid now. Check it before going on.",
      payment_required: "This order is not paid yet.",
      not_cod: "Cash can only be collected on a cash on delivery order.",
      already_collected: "The cash for this order is already recorded.",
      rx_not_required: "This order has no prescription to query.",
      forbidden: "You do not have access to change orders.",
      rate_limited: "Too many changes in a short time. Wait a minute and try again.",
      network: "That did not work. Check your connection and try again.",
    }, // awaiting owner approval
  },
} as const;
