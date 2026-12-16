/**
 * Every visible string of the admin frame (staff-facing, English). Later admin pages add their
 * own groups here. Strings taken from the prototype (design/prototype/admin) or the plan are
 * marked; the rest are written for this task and await owner approval, like the plan's other
 * staff copy.
 */
import type { StaffRole } from "@/server/auth/roles";
import type { OrderStatus } from "@/server/orders/status";
import type { RxRejectReason } from "@/server/prescriptions/review";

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
  // Prescription queue and review (D17)
  rx: {
    title: "Prescriptions", // prototype
    sub: "Oldest first. Open one to check the file against the order, then approve or reject.", // prototype
    noAccess: "Your role cannot open prescriptions.", // awaiting owner approval
    filterLabel: "Filter by status", // prototype
    tabs: { pending: "Awaiting review", approved: "Approved", rejected: "Rejected" }, // prototype
    gridHint: "Use the up and down arrow keys to move between rows, Enter to open details.", // prototype
    tableLabel: "Prescription queue, scrollable", // prototype
    cols: {
      rx: "Rx",
      customer: "Customer",
      order: "Order",
      file: "File",
      uploaded: "Uploaded",
      waiting: "Waiting",
      status: "Status",
    }, // prototype
    open: (code: string) => `Open ${code}`, // prototype
    pdf: (pages: number) => `PDF, ${pages} ${pages === 1 ? "page" : "pages"}`, // awaiting owner approval (prototype: "PDF")
    photo: "Photo", // prototype
    decided: "decided", // prototype (the Waiting cell's label for a decided prescription)
    status: { pending: "Awaiting review", approved: "Approved", rejected: "Rejected" }, // prototype
    empty: {
      pending: "No prescriptions waiting.", // prototype
      approved: "No approved prescriptions yet.", // awaiting owner approval
      rejected: "No rejected prescriptions yet.", // awaiting owner approval
    },
    foot: "Up and down move · Enter opens", // prototype (without the search key)
    loading: "Loading the prescriptions…", // awaiting owner approval
    loadFailed: "The prescriptions could not be loaded. Check your connection and try again.", // awaiting owner approval
    retry: "Try again", // awaiting owner approval
    more: "Load more", // awaiting owner approval
    shown: (n: number) => `${n} shown, oldest first`, // awaiting owner approval (prototype: "n of m prescriptions, oldest first")
    shownDecided: (n: number) => `${n} shown, newest decision first`, // awaiting owner approval
    review: {
      back: "Queue", // prototype
      loadFailed: "This prescription could not be loaded. Check your connection and try again.", // awaiting owner approval
      notFound: "This prescription was not found.", // awaiting owner approval
      uploaded: (when: string) => `uploaded ${when}`, // prototype
      waiting: (age: string) => `waiting ${age}`, // prototype
      viewerNote: "Compare the doctor, date and every medicine with the order items.", // prototype
      itemsTitle: "Order items", // prototype
      cols: { medicine: "Medicine", pack: "Pack", qty: "Qty" }, // prototype (Pack: awaiting owner approval)
      decisionTitle: "Decision", // prototype
      noOrders: "No orders are linked to this prescription.", // awaiting owner approval
      reasons: {
        unreadable: "Illegible or blurry", // prototype
        outdated: "Prescription expired", // prototype
        incomplete: "Doctor's name, registration number, signature or stamp missing", // awaiting owner approval
        patient_mismatch: "Patient's name does not match the prescription", // awaiting owner approval
        not_prescription: "Not a prescription", // awaiting owner approval
        other: "Other (explain in the note)", // prototype
      } satisfies Record<RxRejectReason, string>,
      record: {
        doctor: "Doctor", // prototype
        doctorRegNo: "Doctor reg. no.", // prototype
        rxDate: "Rx date", // prototype
        validUntil: "Valid until", // prototype
        pharmacist: "Pharmacist", // prototype
        checked: "Checked", // prototype
        checkedValue: "Patient, medicines and strengths match the order items", // prototype
        decided: "Decided", // prototype
        reason: "Reason", // prototype
        note: "Note sent", // prototype
        revoked: "Revoked", // awaiting owner approval
        noNote: "No note", // awaiting owner approval
        regNo: (name: string, reg: string) => `${name}, reg. ${reg}`, // prototype
        expired: "This approval has expired. Orders cannot be confirmed, packed or shipped on it.", // awaiting owner approval
        final: "Decisions are final here and are written to the audit trail.", // prototype
      },
      orderStatus: {
        pending_payment: "Awaiting payment",
        placed: "Placed",
        confirmed: "Confirmed",
        packed: "Packed",
        shipped: "Shipped",
        delivered: "Delivered",
        on_hold: "On hold",
        cancelled: "Cancelled",
      } satisfies Record<OrderStatus, string>, // prototype where it has the status, else awaiting owner approval
    },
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
} as const;
