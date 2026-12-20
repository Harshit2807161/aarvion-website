/**
 * Every visible string of the admin frame (staff-facing, English). Later admin pages add their
 * own groups here. Strings taken from the prototype (design/prototype/admin) or the plan are
 * marked; the rest are written for this task and await owner approval, like the plan's other
 * staff copy.
 */
import type { AuditAction } from "@/server/audit";
import type { StaffRole } from "@/server/auth/roles";
import type { NotifyChannel, NotifyType } from "@/server/notifications/rules";
import type { OrderStatus } from "@/server/orders/status";
import type { RxRejectReason } from "@/server/prescriptions/review";

export const ADMIN_COPY = {
  skip: "Skip to content", // prototype
  brandRole: "Staff admin", // prototype
  // H16 m10: starts with the visible "Staff admin" (WCAG 2.5.3 label in name). NEW wording.
  homeLabel: "Staff admin, Aarvion Pharmaceuticals dashboard", // awaiting owner approval
  railLabel: "Aarvion admin", // prototype
  navLabel: "Primary", // prototype
  signOut: "Sign out", // plan
  signOutFailed: "Signing out did not finish, so you are still signed in. Try again.", // awaiting owner approval
  retry: "Try again", // awaiting owner approval
  // A failed read of a list or page (`read-failure.ts`), worded by what answered (D24 Minor 1).
  readFailure: {
    network: (what: string) => `${what} could not be loaded. Check your connection and try again.`,
    limited: (what: string) =>
      `${what} could not be loaded: too many requests in a short time. Wait a minute and try again.`,
    server: (what: string) =>
      `${what} could not be loaded: something went wrong on our side. Try again in a moment.`,
    forbidden: (what: string) => `${what} could not be loaded: your account does not have access.`,
    refused: (what: string, code: string) => `${what} could not be loaded (${code}).`,
    // What each screen names when its read fails.
    subjects: {
      gate: "The staff admin",
      rxQueue: "The prescriptions",
      rx: "This prescription",
      orders: "The orders",
      products: "The products",
      dashboard: "The dashboard",
      queue: "This queue",
      messages: "The messages",
      enquiries: "The enquiries",
    },
  }, // awaiting owner approval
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
    messages: "Messages", // awaiting owner approval
    enquiries: "Enquiries", // B1 plan
  }, // prototype and plan
  gate: {
    loading: "Loading the staff admin…", // awaiting owner approval
    retry: "Try again", // awaiting owner approval
    signInTitle: "Sign in to the staff admin", // plan
    signInHelp: "Use the phone number or email on your staff account.", // awaiting owner approval
    signInHelpEmail: "Use the email on your staff account.", // SMS off; NEW: awaiting owner approval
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
    scrollLabel: "Prescription file, scrolls when zoomed", // awaiting owner approval (D24 visual pass)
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
      // The name typed on the prescription at upload, not the account holder's (V3 m9).
      patient: "Patient", // awaiting owner approval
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
    retry: "Try again", // awaiting owner approval
    more: "Load more", // awaiting owner approval
    shown: (n: number) => `${n} shown, oldest first`, // awaiting owner approval (prototype: "n of m prescriptions, oldest first")
    shownDecided: (n: number) => `${n} shown, newest decision first`, // awaiting owner approval
    review: {
      back: "Queue", // prototype
      notFound: "This prescription was not found.", // awaiting owner approval
      uploaded: (when: string) => `uploaded ${when}`, // prototype
      waiting: (age: string) => `waiting ${age}`, // prototype
      viewerNote: "Compare the doctor, date and every medicine with the order items.", // prototype
      itemsTitle: "Order items", // prototype
      cols: { medicine: "Medicine", pack: "Pack", total: "In all" }, // prototype ("In all" was "Qty"; "Pack", "In all": awaiting owner approval)
      decisionTitle: "Decision", // prototype
      decisionLabel: "Decision", // prototype
      approve: "Approve", // plan
      reject: "Reject", // plan
      revokeTitle: "Revoke this approval?", // plan
      revoke: "Revoke", // plan
      noOrders: "No orders are linked to this prescription.", // awaiting owner approval
      needsRegNo:
        "A pharmacist account needs a registration number before it can decide prescriptions. Ask an admin to add it.", // awaiting owner approval (build D4)
      doctorName: "Doctor's name", // plan
      doctorRegNo: "Doctor's registration no.", // plan
      rxDate: "Prescription date", // plan
      validUntil: "Valid until (optional)", // plan
      validUntilHint: "Leave empty to use 6 months from the prescription date.", // plan
      validThrough: (day: string) => `Valid through ${day}.`, // awaiting owner approval
      attest:
        "I checked that this prescription covers every medicine in the linked orders and names the patient.", // ruling (plan)
      noteLabel: "Note to the customer (optional)", // plan
      noteLabelNeeded: "Note to the customer", // with the reason "Other"; awaiting owner approval
      // The note appears on the customer's Prescriptions page (src/components/rx/rx-list.tsx); no message carries it (V3 m8).
      noteHint:
        "The customer sees this on their Prescriptions page in their account. It is not sent as a message.", // awaiting owner approval
      reasonLegend: "Reason", // prototype
      reasons: {
        unreadable: "Illegible or blurry", // prototype
        outdated: "Prescription expired", // prototype
        incomplete: "Doctor's name, registration number, signature or stamp missing", // awaiting owner approval
        patient_mismatch: "Patient's name does not match the prescription", // awaiting owner approval
        not_prescription: "Not a prescription", // awaiting owner approval
        other: "Other (explain in the note)", // prototype
      } satisfies Record<RxRejectReason, string>,
      approveConsequence: "Moves the linked orders to Confirmed.", // prototype
      rejectConsequence: "Next you see what happens to each linked order.", // awaiting owner approval (build D4)
      // The question before a rejection is sent: what it does to each order and its money (build D4).
      ask: {
        reject: "Reject this prescription?",
        revoke: "Revoke this approval?",
        none: "No open order is linked to it.",
        cancelRefund: (n: string, amount: string) =>
          `${n} is cancelled and ${amount} is refunded to the customer.`,
        cancelUnpaid: (n: string) =>
          `${n} is cancelled. It is not paid yet; a payment that arrives later is refunded.`,
        cancelCod: (n: string) =>
          `${n} is cancelled. It is cash on delivery, so nothing has been paid.`,
        hold: (n: string, status: string, paid: boolean) =>
          `${n} is already ${status.toLowerCase()}, so it goes on hold. If nothing is resolved in 7 days it is cancelled${paid ? " and refunded" : ""}.`,
        stays: (n: string, status: string) => `${n} is not changed (${status}).`,
        // What is sent, from the orders listed: a cancel or a hold sends one message, a refund
        // another once it is done, and an order left as it is sends none.
        message: (o: {
          cancel: boolean;
          hold: boolean;
          refund: boolean;
          late: boolean;
          stays: boolean;
        }) => {
          const moved = [o.cancel && "cancelled", o.hold && "put on hold"].filter(Boolean);
          if (moved.length === 0) return "The customer gets no message. This cannot be undone.";
          const refund = o.refund ? ", and another when a refund is done" : "";
          const late = o.late
            ? " A payment that arrives later is refunded, with a message too."
            : "";
          const stays = o.stays ? " Nothing is sent for an order that is not changed." : "";
          return `The customer gets a message for each order that is ${moved.join(" or ")}${refund}.${late}${stays} This cannot be undone.`;
        },
        yesReject: "Yes, reject",
        yesRevoke: "Yes, revoke",
        back: "Not now",
      }, // awaiting owner approval (build D4)
      errors: {
        doctorName: "Enter the doctor's name as printed.", // prototype
        doctorRegNo: "Enter the doctor's registration number.", // awaiting owner approval
        rxDateMissing: "Enter the date on the prescription.", // prototype
        rxDateFuture: "The prescription date cannot be in the future.", // prototype
        rxDateOld: "This prescription is more than 6 months old. Reject it as expired instead.", // awaiting owner approval
        untilBefore: "Valid until cannot be before the prescription date or today.", // awaiting owner approval
        untilAfter: "Valid until cannot be more than 6 months after the prescription date.", // awaiting owner approval
        attest: "Tick the box to confirm you checked the prescription against the orders.", // prototype (reworded)
        reason: "Choose why the prescription is rejected.", // prototype
        note: "Explain the reason in the note.", // awaiting owner approval
      },
      approveBlocked:
        "The file could not be shown, so this cannot be approved. Ask the customer for a new upload.", // awaiting owner approval (ruling: D17 review)
      approveReady: "The file has been drawn. Approve is available.", // awaiting owner approval (D17 review)
      approveWaiting: "Approve unlocks once the file has been drawn.", // awaiting owner approval (ruling: D17 review)
      rateLimited: "Too many decisions were sent in a short time. Wait a minute, then try again.", // awaiting owner approval
      sendFailed: "The decision could not be sent. Check your connection and try again.", // awaiting owner approval
      unconfirmed:
        "The decision may not have been saved. Open the prescription again to check, then try again.", // awaiting owner approval
      refused: {
        rx_date_in_future: "The prescription date cannot be in the future.",
        rx_outdated: "This prescription is more than 6 months old. Reject it as expired instead.",
        valid_until_out_of_range:
          "Valid until must be after today and no more than 6 months after the prescription date.",
        invalid_date: "One of the dates is not a real date.",
        pharmacist_reg_required:
          "A pharmacist account needs a registration number before it can decide prescriptions.",
      } as Record<string, string>, // awaiting owner approval
      invalid: "The decision was refused. Check the details and try again.", // awaiting owner approval
      alreadyDecided: "Someone else has already decided this prescription.", // awaiting owner approval (build D4)
      busy: "Sending…", // awaiting owner approval
      record: {
        doctor: "Doctor", // prototype
        doctorRegNo: "Doctor reg. no.", // prototype
        rxDate: "Rx date", // prototype
        validUntil: "Valid until", // prototype
        decidedBy: "Decided by", // awaiting owner approval (build D4)
        checked: "Checked", // prototype
        checkedValue: "Patient, medicines and strengths match the order items", // prototype
        decided: "Decided", // prototype
        reason: "Reason", // prototype
        note: "Note shown to the customer", // awaiting owner approval (was "Note sent": no message carries it)
        revoked: "Revoked", // awaiting owner approval
        noNote: "No note", // awaiting owner approval
        // The role is unknown on an old record, and only some reviewers have a number.
        reviewer: (name: string, role: string | null, reg: string | null) =>
          `${name}${role ? ` (${role})` : ""}${reg ? `, reg. ${reg}` : ""}`, // awaiting owner approval (build D4)
        expired: "This approval has expired. Orders cannot be confirmed, packed or shipped on it.", // awaiting owner approval
        final: "Decisions are final here and are written to the audit trail.", // prototype
      },
      report: {
        title: "What happened to the orders", // awaiting owner approval
        confirmed: (n: string) => `Confirmed ${n}`, // plan
        onHold: (n: string) => `Put on hold ${n}`, // plan
        unpaid: "Not paid yet; a late payment is refunded", // awaiting owner approval (build D4)
        // `refund` is the refund's outcome in words, null for cash on delivery.
        cancelled: (n: string, refund: string | null) =>
          `Cancelled ${n}. ${refund ?? "No payment to refund"}.`, // awaiting owner approval (build D4)
        moved: (n: string, status: string) => `${n} moved to ${status}`, // awaiting owner approval
        none: "No orders needed to move.", // awaiting owner approval
        untouched: (n: string, why: string) => `${n} was not changed: ${why}`, // awaiting owner approval
        why: {
          no_edge: {
            pending_payment: "it is still waiting for payment.",
            shipped: "it has already shipped.",
            delivered: "it has already been delivered.",
          },
          payment_unchecked:
            "the gateway could not say whether it was paid. A payment already under way is refunded. It is cancelled automatically once the gateway answers.", // build D4
          payment_mismatch:
            "a payment was found that does not match the order, and it is not refunded automatically. Settle it under Queues, Payment mismatches. If the order is also listed there as unpaid, then use Cancel unpaid.", // build D4
          invalid_transition: "its status does not allow this move.",
          forbidden_actor: "staff cannot make this move.",
          rx_not_valid: "the prescription is not valid for it.",
          payment_required: "its payment is not settled.",
          awb_required: "it needs a courier and tracking number first.",
          reason_required: "it needs a reason first.",
        } as Record<string, Record<string, string> | string>, // awaiting owner approval
        fallback: "it was left as it is.", // awaiting owner approval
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
    rxFailed: "The prescriptions could not be loaded. Check your connection and try again.", // awaiting owner approval
    packFailed: "The orders could not be loaded. Check your connection and try again.", // awaiting owner approval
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
      returnsCashDue: "COD return cash to hand back",
      rxLapsed: "Orders on a lapsed prescription",
      deadNotifications: "Failed messages",
    }, // awaiting owner approval
    cols: {
      rx: "Rx",
      patient: "Patient", // awaiting owner approval (the Rx table's name is the prescription's patient)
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
  // Queues page and return form (D19). Labels from the brief are marked; the rest await owner approval.
  queues: {
    title: "Queues", // prototype (nav)
    sub: "Payments, refunds, returns and cash that need a person. Each action is checked by the server, then its queue reloads.",
    viewOnly: "Your role can see these queues but not act on them.",
    empty: "Nothing waiting.",
    more: "Only the oldest are shown here.",
    seeAll: "Open the full list in Orders",
    seeMessages: "See failed messages",
    truncated: "Only the oldest 500 are shown. Close these to see the rest.",
    cols: {
      order: "Order",
      customer: "Customer",
      payment: "Payment",
      paymentId: "Payment id",
      reason: "Reason",
      amounts: "Paid / order total",
      rx: "Rx",
      status: "Status",
      waiting: "Waiting",
      action: "Action",
    },
    sections: {
      mismatches: {
        title: "Payment mismatches", // brief
        hint: "Payments Razorpay captured that no order could take. Refund each one in full in the Razorpay dashboard, then close it here. Never refund the payment an order is using.",
      },
      checkBlocked: {
        title: "Payment checks blocked", // brief
        hint: "Unpaid online orders the system stopped checking. Check again asks Razorpay and applies a captured payment. Before Cancel unpaid: a payment of a different amount, or partly refunded, must first be refunded in full in the Razorpay dashboard.",
      },
      refundsBlocked: {
        title: "Refunds blocked", // brief
        hint: "Fix the cause in Razorpay before you retry. If a refused refund was partly refunded by hand, refund the rest by hand, so it is refunded in full, before you retry. A payment already refunded is never retried: mark it refunded with its Razorpay refund id.",
      },
      codToCollect: {
        title: "COD to collect", // brief
        hint: "Delivered cash on delivery orders whose cash is not recorded yet. Mark one when the courier has paid the cash in.",
      },
      returnsOpen: {
        title: "Returns", // brief
        hint: "Open returns waiting for a decision. Approving an online order refunds it in full through Razorpay. Approving a COD order means you hand the cash back yourself.",
      },
      returnsCashDue: {
        title: "COD return cash to hand back",
        hint: "Approved COD returns. Mark one when the customer has the cash back.",
      },
      rxLapsed: {
        title: "Orders on a lapsed prescription",
        hint: "The approved prescription on these orders is no longer valid, so they cannot be confirmed, packed or shipped. Next step: put the order on hold with the reason Prescription query, so the customer is asked to contact customer care.",
      },
      deadNotifications: {
        title: "Failed messages",
        hint: "Messages to customers that could not be sent. Read and resend them on the failed messages page.",
      },
    },
    mismatchReasons: {
      order: "Paid against another order",
      amount: "Different amount",
      refunded: "Partly refunded",
      state: "Second payment on this order",
    }, // brief
    errors: {
      stale:
        "This order changed while you were looking at it. It has been read again: check it and try again.",
      conflict:
        "This order changed while you were looking at it. It has been read again: check it and try again.",
      not_refunded_at_gateway: "Razorpay does not show this payment as refunded yet.", // brief
      already_resolved: "This mismatch was already closed.",
      not_settleable: "This return has no cash to hand back.",
      payment_captured:
        "Razorpay shows a captured payment on this order. Use Check again, which applies it.",
      refund_not_found: "Razorpay has no refund with this id for this payment. Check the id.",
      refund_not_processed: "Razorpay has not finished this refund yet. Wait, then try again.",
      gateway_unavailable:
        "Razorpay could not be reached. Nothing was changed. Try again in a minute.",
      rate_limited: "Too many changes in a short time. Wait a minute and try again.",
      not_blocked: "This order is no longer blocked.",
      not_retryable: "This refund must not be retried. Mark it refunded instead.",
      not_markable: "This refund cannot be marked as refunded.",
      refund_id_required: "Enter the Razorpay refund id.",
      why_required: "Choose why no refund is needed.",
      forbidden: "Your role cannot do this.",
      not_found: "This was not found. It may already be closed.",
      no_open_return: "This return is no longer open.",
      not_refundable: "This order is not paid, so it cannot be refunded.",
      already_collected: "The cash for this order is already recorded.",
      invalid_transition: "This order cannot take that step now.",
      rx_not_required: "This order has no prescription to query.",
      return_exists: "This order already has a return.",
      // NEW (H16 m13): the customer's account was erased while the return was being opened.
      customer_erased: "This customer's account has been deleted, so a return cannot be opened.",
      not_delivered: "Only a delivered order can have a return.",
      window_closed:
        "The report is more than 48 hours after delivery, so a return cannot be opened.",
      reported_before_delivery: "The report time is before the delivery.",
      reported_in_future: "The report time is in the future.",
      invalid_request: "That request was not accepted. Reload the page and try again.",
      server: "Something went wrong on the server. Reload before you try again.",
      network: "That did not work. Check your connection and try again.",
      unauthenticated: "You have been signed out. Sign in again to go on.",
    },
    act: {
      refundedInRazorpay: "I refunded it in Razorpay", // brief
      noRefund: "No refund needed", // brief
      recheck: "Check again", // brief
      cancelUnpaid: "Cancel unpaid", // brief
      retry: "Retry refund", // brief
      markRefunded: "Mark refunded", // brief
      codCollected: "Mark COD collected", // brief
      approveRefund: "Approve and refund", // brief
      approveCod: "Approve (COD, refund outside the app)", // brief
      reject: "Reject", // brief
      settle: "Mark cash handed back",
      hold: "Put on hold: Prescription query",
      confirm: "Confirm",
      keep: "Not now",
    },
    ask: {
      refundedInRazorpay:
        "Close this mismatch? The server first checks with Razorpay that the payment is refunded in full.",
      noRefund: "Close this mismatch without a refund? Only when no money is owed.",
      cancelUnpaid:
        "Cancel this unpaid order? The server checks Razorpay for a captured payment first. This cannot be undone.",
      retry: (amount: string) => `Send this ${amount} refund to Razorpay again?`,
      markRefundedCaptured: (id: string) =>
        `Record this order as refunded with Razorpay refund ${id}, for the whole payment Razorpay captured (it differs from the order total)? The server checks it with Razorpay first, and the customer gets a message that the order is refunded.`,
      markRefunded: (id: string, amount: string) =>
        `Record this order as refunded in full (${amount}) with Razorpay refund ${id}? The server checks it with Razorpay first, and the customer gets a message that the order is refunded.`,
      codCollected: "Record the cash for this order as collected?",
      approveRefund: (amount: string) =>
        `Approve this return and refund ${amount} through Razorpay?`,
      approveCod: "Approve this return? You hand the cash back yourself, then mark it here.",
      reject: "Reject this return? The customer is not refunded.",
      settle: "Record that the customer has the cash back?",
      // By the order's state: paid online waits and is refunded; otherwise nothing was paid.
      hold: (refunds: boolean) =>
        refunds
          ? "Put this order on hold? The customer is asked to contact customer care about the prescription. If it was paid, its refund waits while it is on hold, and if nothing is resolved in 7 days the order is cancelled and refunded."
          : "Put this order on hold? The customer is asked to contact customer care about the prescription. Nothing was paid, so if nothing is resolved in 7 days the order is cancelled and there is nothing to refund.", // awaiting owner approval
    },
    why: {
      label: "Why is no refund needed?",
      choose: "Choose…",
      duplicate_report: "The same payment reported twice",
      test_payment: "A test payment",
      other: "Other",
    },
    refundId: {
      label: "Razorpay refund id",
      bad: "Enter the refund id as Razorpay shows it, starting with rfnd_.",
    },
    done: {
      resolved: "Mismatch closed.",
      placed: "Payment found: the order is placed.",
      already: "This payment was already applied.",
      refunding: "The order was cancelled, so this payment is being refunded.",
      mismatch:
        "A payment was found that does not match the order. It is listed under Payment mismatches.",
      released: "No payment found. The system will check this order again.",
      cancelled: "Order cancelled as unpaid.",
      markedRefunded: "Recorded as refunded.",
      codCollected: "Cash recorded as collected.",
      approvedCod: "Return approved. Hand the cash back, then mark it under COD return cash.",
      rejected: "Return rejected.",
      settled: "Cash handed back is recorded.",
      held: "Order put on hold. The customer is asked to contact customer care.",
      opened: "Return opened.",
    },
    refund: {
      requested: "Refund sent to Razorpay.",
      processed: "Refunded.",
      blocked: "Razorpay refused the refund again. It stays in Refunds blocked.",
      later: "The refund will be retried automatically.",
      notDue: "The refund was not sent now. Open the order to see why.",
    },
    returnForm: {
      title: "Open a return",
      reason: "Reason",
      choose: "Choose…",
      reasons: { damaged: "Damaged", wrong_item: "Wrong item", expired: "Expired" },
      reportedAt: "When did the customer report it?", // brief
      reportedHint: "Date and time in IST.",
      note: "Note (optional)",
      deadline: (when: string) =>
        `The customer must have reported it by ${when} IST, 48 hours after delivery.`,
      submit: "Open return",
      missingReason: "Choose a reason.",
      missingTime: "Enter when the customer reported it.",
    },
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
    searchPlaceholder: "AAR-2612-00041", // awaiting owner approval
    searchButton: "Find", // awaiting owner approval
    searchInvalid: "Enter the full order number, like AAR-2612-00041.", // awaiting owner approval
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
      needs_confirm: "Orders to confirm",
      returns_cash_due: "COD return cash to hand back",
      rx_lapsed: "Orders on a lapsed prescription",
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
      codCollected: "Cash collected", // awaiting owner approval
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
    loading: "Loading orders…", // awaiting owner approval
    // Detail
    back: "All orders", // awaiting owner approval
    placedOn: (when: string) => `Placed ${when}`, // prototype
    detailLoadFailed: "This order could not be loaded. Check your connection and try again.", // awaiting owner approval
    notFound: "There is no order with this number.", // awaiting owner approval
    working: "Working…", // awaiting owner approval
    reloading: "Reloading the order…", // awaiting owner approval
    // A read of the order that failed. After an action it is worded as a read (never as the action
    // failing), with "saved" only when the action itself succeeded; the first load has its own words.
    readAgain: {
      server:
        "The order could not be read again: something went wrong on our side. Try again in a moment.",
      refused: (code: string) => `The order could not be read again (${code}).`,
      rateLimited: "Too many requests in a short time. Wait a minute and try again.",
      network: "The order could not be read again. Check your connection and try again.",
      saved: "The change above was saved.",
    }, // awaiting owner approval
    loadServer:
      "This order could not be loaded: something went wrong on our side. Try again in a moment.", // awaiting owner approval
    loadRefused: (code: string) => `This order could not be loaded (${code}).`, // awaiting owner approval
    reloadFailed: "Reload the order to make another change.", // awaiting owner approval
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
      prescription_rejected: "Prescription rejected", // awaiting owner approval (build D4)
      prescription_not_approved: "Prescription not approved",
      customer_request: "Customer asked to cancel",
      out_of_stock: "Out of stock",
      undeliverable: "Cannot deliver to this address",
      rto: "Returned to sender by the courier", // NEW (D24 I2)
      payment_not_completed: "Payment not completed",
      other: "Other",
    }, // awaiting owner approval
    // By the order's real state: a paid order is refunded, a COD or unpaid one has nothing to refund.
    holdEnds: (when: string, refunds: boolean) =>
      refunds
        ? `If this is not resolved, the order is cancelled and refunded on ${when}.`
        : `If this is not resolved, the order is cancelled on ${when}. Nothing was paid, so there is nothing to refund.`, // awaiting owner approval
    heldFor: (why: string) => `On hold: ${why}.`, // awaiting owner approval
    itemsTitle: "Items", // prototype
    cols2: { medicine: "Medicine", pick: "To pack", amount: "Amount" }, // prototype ("To pack" was "Qty", awaiting owner approval)
    packs: (n: number) => `${n} ${n === 1 ? "pack" : "packs"}`, // awaiting owner approval
    totals: {
      mrp: "MRP total",
      discount: "Discount",
      prepaid: "Online payment discount",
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
    returnStates: { open: "Return open", approved: "Return approved", rejected: "Return rejected" }, // awaiting owner approval
    // Beside an approved cash on delivery return: awaiting owner approval (final check)
    returnCash: {
      unrecorded:
        "This order’s cash is not recorded as collected. If the customer paid, hand it back, then mark it under Queues, COD return cash to hand back.",
      due: "The cash is not recorded as handed back yet. When the customer has it, mark it under Queues, COD return cash to hand back.",
      done: "The cash has been handed back to the customer.",
    },
    otherTitle: "Other orders from this customer", // awaiting owner approval
    duplicate: "Possible duplicate: same cart", // awaiting owner approval
    // Actions
    act: {
      confirm: "Confirm order",
      hold: "Put on hold",
      holdTitle: "The reason recorded is: Prescription query", // awaiting owner approval
      pack: "Mark packed",
      ship: "Ship order",
      deliver: "Mark delivered",
      cod_collected: "Mark cash collected",
      cancel: "Cancel order",
      return_to_sender: "Returned to sender", // NEW (D24 I2)
    }, // prototype (rest awaiting owner approval)
    shipForm: {
      courier: "Courier",
      courierHint: "Choose one or type another.",
      awb: "AWB",
      tracking: "Tracking link (https)",
      trackingHint:
        "The customer gets the courier and AWB by SMS and email, and this link by email only.", // prototype, reworded to match the messages
      // SMS off; NEW: awaiting owner approval
      trackingHintEmail: "The customer gets the courier, AWB and this link by email.",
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
      noteBad:
        "The note has invisible or special characters (such as line breaks). Remove them and try again.", // NEW
      noteRefused:
        "The note was not accepted. Remove any invisible or special characters and try again.", // NEW
      reasonPlaceholder: "Choose a reason",
      reasonMissing: "Choose a reason for the cancellation.",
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
      return_to_sender: "Order cancelled as returned to sender.", // NEW (D24 I2)
    }, // awaiting owner approval
    // NEW (D24 I2): the confirm step of a cancel after packing names what happens to the money.
    lateCancel: {
      packedLead:
        "A packed order can only be cancelled as out of stock. The customer gets a message.",
      cancelAndRefund: (amount: string) => `Cancel and refund ${amount}`,
      rtoAsk:
        "The courier brought this order back. Mark it returned to sender? The order is cancelled and the customer gets a message.",
      rtoRefund: (amount: string) => `Mark returned to sender — refunds ${amount}`,
      rtoNoCash: "Mark returned to sender — no cash to collect",
      back: "Not yet",
    },
    errors: {
      stale: "This order changed while you were looking at it. Check it and try again.", // plan (awaiting owner approval)
      conflict:
        "Another change to this order was saved at the same moment. Check it and try again.",
      refused: (code: string) =>
        `The server refused this action (${code}). Reload the order and try again.`,
      invalid_transition: "This order cannot take that step now. Check it and try again.",
      rx_not_valid: "The prescription on this order is not valid now. Check it before going on.",
      payment_required: "This order is not paid yet.",
      not_cod: "Cash can only be collected on a cash on delivery order.",
      already_collected: "The cash for this order is already recorded.",
      rx_not_required: "This order has no prescription to query.",
      use_cancel_unpaid:
        "This order's payment is being checked. Use Cancel unpaid, which checks the payment first.",
      forbidden: "You do not have access to change orders.",
      rate_limited: "Too many changes in a short time. Wait a minute and try again.",
      invalid_request: "The server did not accept this action. Reload the order and try again.",
      invalid_json: "The server did not accept this action. Reload the order and try again.",
      bad_origin:
        "This page could not be verified. Reload it and sign in again if it keeps happening.",
      not_found: "This order no longer exists. Go back to the orders list.",
      payload_too_large: "The note is too long. Shorten it and try again.",
      server: "Something went wrong on our side. Try again in a moment.",
      network: "That did not work. Check your connection and try again.",
    }, // awaiting owner approval
  },
  // Products (D20)
  products: {
    title: "Products", // prototype
    sub: "The MRP is for one strip or bottle. The selling price is for one pack as sold, at 30% off its MRP, and is never stored. MRP edits are written to the audit trail.", // awaiting owner approval
    noAccess: "Your role cannot edit products.", // awaiting owner approval
    searchLabel: "Search", // awaiting owner approval (V3 m10)
    searchPlaceholder: "Name or slug", // awaiting owner approval
    areaLabel: "Therapy area", // prototype
    allAreas: "All", // prototype
    statusLabel: "Status", // prototype
    statuses: { all: "All", on: "Active", off: "Inactive" }, // prototype
    needsSwap: "Needs photo swap", // prototype
    gridHint: "Use the up and down arrow keys to move between rows, Enter to open details.", // prototype
    tableLabel: "Products, scrollable", // prototype
    cols: {
      photo: "Photo",
      product: "Product",
      composition: "Composition",
      pack: "Pack",
      mrp: "MRP (one strip or bottle)", // awaiting owner approval
      price: "Selling price (one pack)", // awaiting owner approval
      area: "Therapy area",
      photoState: "Photo",
      active: "Active",
    }, // prototype
    count: (n: number, total: number) => `${n} of ${total} products`, // prototype
    foot: "Up and down move · Enter edits · Esc closes", // prototype (without the search key)
    emptyTitle: "No products match.", // prototype
    emptyHint: (total: number) => `Clear a filter to see all ${total}.`, // prototype
    emptySearchHint: (total: number) => `Clear the search or a filter to see all ${total}.`, // awaiting owner approval
    swapChip: "Needs swap", // prototype
    sources: {
      aarvion: "Aarvion pack",
      win2age: "Win2Age pack",
      unbranded: "Unbranded",
      placeholder: "Placeholder",
    }, // plan (the photo editor's four choices)
    loading: "Loading the products…", // awaiting owner approval
    loadFailed: "The products could not be loaded. Check your connection and try again.", // awaiting owner approval
    retry: "Try again", // awaiting owner approval
    switchLabel: (name: string) => `${name} active`, // prototype
    goBack: "Go back", // prototype
    hideTitle: (name: string) => `Hide ${name} from the store?`, // plan
    hideBody:
      "Shoppers will no longer see it or be able to buy it. You can switch it back on at any time.", // awaiting owner approval
    hideOk: "Hide product", // awaiting owner approval
    nowActive: (name: string) => `${name} is now active in the store.`, // awaiting owner approval
    nowHidden: (name: string) => `${name} is now hidden from the store.`, // awaiting owner approval
    staleEdit:
      "This product changed since you opened it. Reload to see the latest version (your edits here will be lost), or keep editing to copy them first.", // awaiting owner approval
    reloadDiscard: "Discard my edits and reload", // awaiting owner approval
    reload: "Reload", // awaiting owner approval
    edit: (name: string) => `Edit ${name}`, // prototype
    close: "Close panel (Esc)", // prototype
    cancel: "Cancel", // prototype
    save: "Save changes", // prototype
    saving: "Saving…", // awaiting owner approval
    editSub: (area: string, form: string) => `${area} · ${form}`, // prototype
    name: "Name", // prototype
    pack: "Pack", // prototype
    packHint:
      "One strip or bottle, e.g. Strip of 10 tablets. Strips are sold in packs of at least 30.", // awaiting owner approval
    form: "Dosage form", // awaiting owner approval
    area: "Therapy area", // prototype
    composition: "Composition", // prototype
    ingredient: (n: number) => `Ingredient ${n}`, // prototype
    strength: (n: number) => `Strength ${n}`, // prototype
    ingredientHint: "Ingredient", // prototype
    strengthHint: "Strength", // prototype
    addIngredient: "Add ingredient", // prototype
    removeIngredient: (n: number) => `Remove ingredient ${n}`, // prototype
    activeLabel: "Active in the store", // awaiting owner approval
    auditNote:
      "MRP, price-affecting and status changes are written to the audit trail with your name and the time.", // prototype
    errName: "Enter the product name.", // prototype
    errPack: "Enter the pack, for example Strip of 10 tablets.", // awaiting owner approval
    errPackStrip:
      "Use Strip of 10 tablets (or capsules), Bottle of 30 tablets (or capsules), 10 ml or 30 g.", // awaiting owner approval
    packFix: "Fix the pack", // awaiting owner approval (in place of a price: a strip with no readable count)
    errForm: "Enter the dosage form.", // awaiting owner approval
    errIngredient: "Ingredient needed.", // prototype
    errStrength: "Strength needed.", // prototype
    discardTitle: "Discard your changes?", // prototype
    discardBody: "You have unsaved edits to this product.", // prototype
    discardOk: "Discard changes", // prototype
    keepEditing: "Keep editing", // awaiting owner approval
    saved: (name: string) => `${name} saved.`, // awaiting owner approval
    fieldNames: {
      name: "The name",
      packLabel: "The pack",
      dosageForm: "The dosage form",
      composition: "The composition",
    }, // awaiting owner approval
    claims: (field: string, word: string) =>
      `${field} makes a claim the store cannot make ("${word}"). Reword it and try again.`, // awaiting owner approval
    claimsUnknown: "The text makes a claim the store cannot make. Reword it and try again.", // awaiting owner approval
    areasButton: "Therapy areas", // awaiting owner approval
    mrp: "MRP (₹ per strip or bottle)", // awaiting owner approval
    mrpHint: "Must be ₹21 or more. Use ₹404 when the printed MRP cannot be read.", // prototype
    selling: "Selling price", // prototype
    sellingFormula: "(30% off MRP)", // awaiting owner approval
    sellingNote: "Never stored. Always 30% off the MRP of the pack, rounded down to a whole rupee.", // awaiting owner approval
    enterMrp: "Enter an MRP", // prototype
    cannotCompute: "Cannot compute yet", // prototype
    errMrpEmpty: "Enter the MRP.", // prototype
    errMrpNumber: "MRP must be a number, like 380 or 404.50.", // prototype
    errMrpLow: "MRP must be ₹21 or more.", // awaiting owner approval
    errMrpHigh: "MRP cannot be more than ₹1,00,000.", // awaiting owner approval
    confirmMrpTitle: (from: string, to: string) =>
      `Change MRP from ${from} to ${to}? That is more than 25%.`, // plan
    confirmMrpBody: "Check it is not a typo. It goes live on the store as soon as you save.", // prototype
    confirmMrpOk: "Change MRP", // prototype
    confirmPackTitle: (from: string, to: string) => `Change the pack from ${from} to ${to}?`, // awaiting owner approval
    confirmPackOk: "Change the pack", // awaiting owner approval
    was: "Was", // prototype
    now: "Now", // prototype
    wasNow: (mrp: string, pack: string, price: string) => `MRP ${mrp}. ${pack} at ${price}`, // awaiting owner approval
    // The therapy-area panel
    areasTitle: "Therapy areas", // awaiting owner approval
    areasSub: "Rename an area, or change whether shoppers can see it.", // awaiting owner approval
    areaName: "Name", // awaiting owner approval
    areaStatus: "Shown to shoppers", // awaiting owner approval
    areaStatuses: { live: "Live", coming_soon: "Coming soon", hidden: "Hidden" }, // awaiting owner approval
    areaSave: "Save", // awaiting owner approval
    areaSaved: (name: string) => `${name} saved.`, // awaiting owner approval
    // D24 Minor 4: a live area set to Hidden or Coming soon asks first.
    areaOffTitle: (name: string) => `Take ${name} off the store?`, // awaiting owner approval
    areaOffBody: "Shoppers will no longer see or buy this area's products until it is live again.", // awaiting owner approval
    areaOffOk: "Take it off the store", // awaiting owner approval
    areaEdit: (name: string) => `Edit ${name}`, // awaiting owner approval
    areaErrors: {
      invalid_request: "The name must be 2 to 40 characters, with no hidden characters.", // awaiting owner approval
      claims_not_allowed: "The name makes a claim the store cannot make. Reword it and try again.", // awaiting owner approval
      no_active_products:
        "An area cannot go live with no active product. Switch a product on in it first.", // awaiting owner approval
      no_change: "Nothing was changed.", // awaiting owner approval
      not_found: "This area is missing from the store. Reload the page.", // awaiting owner approval
    },
    // The photo editor
    changePhotos: (name: string) => `Change photos of ${name}`, // awaiting owner approval
    changePhotosShort: "Change photos", // awaiting owner approval
    photosTitle: (name: string) => `Photos of ${name}`, // awaiting owner approval
    photosSub: "JPG, PNG or WebP up to 4 MB each. Front of the pack on a plain background.", // prototype (4 MB, not 5)
    swapBanner: {
      placeholder:
        "This product shows a placeholder image. Add photos of Aarvion's own pack, then save.",
      win2age: "These photos show a Win2Age pack. Replace them with photos of Aarvion's own pack.",
      unbranded:
        "These photos show an unbranded pack. Replace them with photos of Aarvion's own pack.",
    }, // awaiting owner approval (saving marks the pack as Aarvion's and clears Needs photo swap)
    photosReady: (n: number) => `${n} ${n === 1 ? "photo" : "photos"} ready`, // awaiting owner approval
    savedMeanwhile: "Saved by someone else meanwhile. Saving your list replaces these.", // awaiting owner approval
    staleKept:
      "This product changed while you were working. Your uploaded photos are kept: check them and save again.", // awaiting owner approval
    seedNote:
      "The current photos and cutout come with the catalogue and are replaced when you save new ones.", // awaiting owner approval
    photosHeading: "Photos", // awaiting owner approval
    addPhotos: "Add photos", // awaiting owner approval
    cutoutHeading: "Cutout (optional, transparent background)", // awaiting owner approval
    addCutout: "Add cutout", // awaiting owner approval
    replaceCutout: "Replace cutout", // awaiting owner approval
    removeCutout: "Remove cutout", // awaiting owner approval
    photoN: (n: number) => `Photo ${n}`, // awaiting owner approval
    moveUp: (n: number) => `Move photo ${n} up`, // awaiting owner approval
    moveDown: (n: number) => `Move photo ${n} down`, // awaiting owner approval
    removePhoto: (n: number) => `Remove photo ${n}`, // awaiting owner approval
    firstIsMain: "The first photo is the one shoppers see first.", // awaiting owner approval
    sourceLabel: "Photos show", // awaiting owner approval
    savePhotos: "Save photos", // awaiting owner approval
    photosSaved: (name: string) => `${name} photos saved.`, // awaiting owner approval
    uploading: (name: string) => `Uploading ${name}…`, // awaiting owner approval
    tryAgain: "Try again", // awaiting owner approval
    remove: "Remove", // awaiting owner approval
    maxPhotos: "A product holds up to 6 photos.", // awaiting owner approval
    needPhoto: "Add at least one photo of the pack.", // awaiting owner approval
    tooBig: (name: string) => `${name} is over 4 MB. Export a smaller image.`, // prototype (4 MB)
    badType: (name: string) => `${name} is not a JPG, PNG or WebP image.`, // prototype
    uploadErrors: {
      payload_too_large: "That file is over 4 MB. Export a smaller image.",
      unsupported_type: "That file is not a JPG, PNG or WebP image.",
      too_many_pixels: "That image is over 25 megapixels. Export a smaller one.",
      animated: "That is a moving image. Use a still one.",
      corrupt: "That file could not be read as an image.",
      invalid_file: "That file is empty.",
      conflict: "That file clashes with a stored one. Try another export of it.",
    }, // awaiting owner approval
    busy: (sec: number | undefined) =>
      `The image service is busy. Try again${sec === undefined ? " in a moment" : ` in ${sec} seconds`}.`, // awaiting owner approval
    photoSaveErrors: {
      image_missing: "A photo is no longer stored. Remove it and upload it again.",
      invalid_image: "A photo does not belong to this product. Remove it and upload it again.",
    }, // awaiting owner approval
    // Add product
    add: "Add product", // prototype
    addSub: "Added inactive: switch it on from the table when it is ready.", // awaiting owner approval
    addSave: "Add product", // prototype
    slug: "Slug", // awaiting owner approval
    slugHint:
      "Its web address: lowercase letters, digits and hyphens. Fixed once a photo is added.", // awaiting owner approval
    family: "Family slug", // awaiting owner approval
    familyHint: "Joins other strengths of the same medicine. Keep the slug for a new medicine.", // awaiting owner approval
    variant: "Variant label (optional)", // awaiting owner approval
    variantHint: "For example 50/1000.", // awaiting owner approval
    schedule: "Schedule", // prototype
    schedules: { H: "Schedule H", H1: "Schedule H1", G: "Schedule G", OTC: "Over the counter" }, // prototype and the server's four
    rx: "Prescription required", // prototype
    rxForced: "Schedule H and H1 medicines always need a prescription.", // prototype
    rxOptional: "Optional for other products.", // prototype
    maker: "Manufacturer (optional)", // awaiting owner approval
    marketer: "Marketer", // awaiting owner approval
    chooseArea: "Choose a therapy area", // prototype
    errSlug: "Enter the slug: lowercase letters, digits and hyphens.", // awaiting owner approval
    errArea: "Choose a therapy area.", // prototype
    errMarketer: "Enter the marketer.", // awaiting owner approval
    errPhoto: "Add at least one photo of the pack.", // awaiting owner approval
    slugFirst: "Set a valid slug first: the photos are stored under it.", // awaiting owner approval
    added: (name: string) =>
      `${name} added. It is inactive: switch it on from the table when it is ready.`, // awaiting owner approval
    mrpNa: "Printed MRP not available — use the default (₹404)", // awaiting owner approval
    defaultMrp: "(default)", // awaiting owner approval (the table marks a product on the default MRP)
    placeholderNote:
      "No photo needed: the shared placeholder pack is shown until you add photos in the photo editor.", // awaiting owner approval
    slugCheckFailed: "The slug could not be checked. Check your connection and try again.", // awaiting owner approval
    slugTakenCleared:
      "That slug is already used by another product. The photos you added were removed (they were stored under it): choose a different slug and add them again.", // awaiting owner approval
    createErrors: {
      slug_taken: "That slug is already used by another product. Choose a different one.",
      rx_rule: "Schedule H and H1 medicines always need a prescription.",
      image_missing: "A photo is no longer stored. Remove it and upload it again.",
      invalid_image: "A photo does not belong to this product. Remove it and upload it again.",
    }, // awaiting owner approval
    createFieldNames: {
      slug: "The slug",
      familySlug: "The family slug",
      variantLabel: "The variant label",
      manufacturer: "The manufacturer",
      marketer: "The marketer",
    }, // awaiting owner approval
    errors: {
      invalid_request:
        "Some values are not allowed. Remove any hidden characters and check that the MRP is between ₹21 and ₹1,00,000.", // awaiting owner approval
      stale: "This product changed since you opened it. Reload to see the latest version.", // awaiting owner approval
      last_active_product:
        "This is the last active product of a live therapy area, so it cannot be hidden or moved. Switch on another product in that area first.", // awaiting owner approval
      pack_unreadable:
        "Use Strip of 10 tablets (or capsules), Bottle of 30 tablets (or capsules), 10 ml or 30 g.", // awaiting owner approval
      confirm_required:
        "That changes the MRP by more than 25%, or what a pack holds. Confirm it, then save again.", // awaiting owner approval
      no_change: "Nothing was changed.", // awaiting owner approval
      not_found: "This product no longer exists. Reload the list.", // awaiting owner approval
      rate_limited: "Too many changes in a short time. Wait a few minutes, then try again.", // awaiting owner approval
      forbidden: "Your role cannot edit products.", // awaiting owner approval
      network: "The change could not be sent. Check your connection and try again.", // awaiting owner approval
      other: "The change could not be saved. Try again.", // awaiting owner approval
    },
  },
  // Staff list and audit trail (D21)
  staff: {
    title: "Staff", // prototype
    sub: "Everyone signs in with an OTP. Sessions end after 30 minutes idle.", // prototype
    lockNote:
      "Read only here. Roles are granted from the command line by an admin, and every change is written to the audit trail.", // prototype
    noAccess: "Only an administrator can open the staff list.", // awaiting owner approval
    tableLabel: "Staff, scrollable", // prototype
    cols: {
      name: "Name",
      role: "Role",
      reg: "Registration no.",
      status: "Status",
      last: "Last sign-in",
    }, // prototype (no Mobile column: DPDP minimisation)
    status: { active: "Active", suspended: "Suspended" }, // prototype
    never: "Not yet", // awaiting owner approval
    none: "none", // awaiting owner approval (read by a screen reader for an empty cell)
    forbidden: "Your account can no longer open the staff list.", // awaiting owner approval (an account that lost staff access; a signed-out one meets the sign-in panel)
    refused: (code: string) => `The staff list was refused (${code}).`, // awaiting owner approval (any other 4xx)
    ago: (age: string) => `${age} ago`, // prototype
    count: (n: number, pharmacists: number, operations: number, admins: number) =>
      `${n} staff: ${pharmacists} ${pharmacists === 1 ? "pharmacist" : "pharmacists"}, ${operations} operations, ${admins} admin`, // awaiting owner approval (the prototype always says "pharmacists")
    loading: "Loading the staff…", // awaiting owner approval
    loadFailed: "The staff list could not be loaded. Check your connection and try again.", // awaiting owner approval
    retry: "Try again", // awaiting owner approval
  },
  audit: {
    title: "Audit trail", // prototype
    filterLabel: "Filter the audit trail", // awaiting owner approval
    actionLabel: "What", // prototype column
    actionAll: "Any action", // awaiting owner approval
    typeLabel: "Record type", // awaiting owner approval
    typeAll: "Any record", // awaiting owner approval
    types: {
      order: "Order",
      prescription: "Prescription",
      product: "Product",
      category: "Category",
      user: "Account",
      notification: "Message",
    }, // awaiting owner approval
    recordLabel: "Record id", // prototype ("Record id, person or action")
    recordPlaceholder: "Number, slug or id", // awaiting owner approval
    needType: "Choose a record type to look this id up in, then press Filter.", // awaiting owner approval
    idInvalid: {
      order: "Enter an order number such as AAR-2612-00041.",
      product: "Enter the product's slug, such as sacuwin-100, in lower case.",
      category: "Enter the category's slug, such as hair-care, in lower case.",
      id: "Enter the record's 24-character id.",
      server: "That record id is not valid for this record type.",
    }, // awaiting owner approval
    noAccess: "Your account can no longer open the audit trail.", // awaiting owner approval
    notFound: "The audit trail was not found. Reload the page.", // awaiting owner approval
    rateLimited: "Too many requests. Wait a minute, then try again.", // awaiting owner approval
    refused: (code: string) => `The audit trail was refused (${code}).`, // awaiting owner approval (any other 4xx)
    none: "none", // awaiting owner approval (read by a screen reader for an empty cell)
    apply: "Filter", // awaiting owner approval
    clear: "Clear filter", // awaiting owner approval
    tableLabel: "Audit trail, scrollable", // prototype
    cols: { when: "When", who: "Who", what: "What", record: "Record" }, // prototype
    system: "System", // awaiting owner approval
    customer: "Customer", // awaiting owner approval
    removedStaff: "Former staff member", // awaiting owner approval
    viaPaid: "recorded with the payment", // awaiting owner approval (B3: who did a staff capture)
    filterRecord: "Show only this record's entries", // awaiting owner approval
    foot: "Append-only. Entries cannot be edited or removed here.", // prototype
    count: (n: number) => `${n} ${n === 1 ? "entry" : "entries"}, newest first`, // awaiting owner approval (the prototype says "N of M entries")
    more: "Load older entries", // awaiting owner approval
    empty: "No entries match.", // prototype
    emptyHint: "Try another action or a record id.", // awaiting owner approval
    loading: "Loading the audit trail…", // awaiting owner approval
    loadFailed: "The audit trail could not be loaded. Check your connection and try again.", // awaiting owner approval
    // What staff read under an entry instead of its internal keys (V3 m3)
    meta: {
      keys: {
        amountPaise: "Amount",
        capturedPaise: "Captured",
        expectedPaise: "Expected",
        totalPaise: "Order total",
        payablePaise: "Order total",
        mrpPaise: "MRP",
        paymentId: "Payment id",
        source: "Source",
        reason: "Reason",
        resolution: "Resolution",
        why: "Why",
        channel: "Channel",
        method: "Payment",
        packs: "Packs",
        type: "Message",
        category: "Category",
        mrpSource: "MRP from",
        imageSource: "Photos from",
        count: "Count",
        status: "Showing",
        decision: "Decision",
        settlement: "Settlement",
        kind: "File",
        pages: "Pages",
        slug: "Product",
        migration: "Migration",
        group: "Group",
        errors: "Failed checks",
        code: "Code",
        examined: "Examined",
        deleted: "Deleted",
        kept: "Kept",
        files: "Files",
        moved: "Orders moved",
        untouched: "Orders unchanged",
        field: "Changed",
      } as Record<string, string>,
      changed: "Changed", // awaiting owner approval
      range: (from: string, to: string) => `${from} to ${to}`, // awaiting owner approval
      packRange: (from: string, to: string) => `Pack ${from} to ${to}`, // awaiting owner approval
      mrpRange: (from: string, to: string) => `MRP ${from} to ${to}`, // awaiting owner approval
      by: "By", // awaiting owner approval
      via: { cli: "From the command line" } as Record<string, string>, // awaiting owner approval
      flags: {
        isNewUser: { true: "New account", false: "Existing account" },
        revoked: { true: "Revoked", false: null },
        late: { true: "Paid late", false: null },
        cutout: { true: "With a cutout", false: "No cutout" },
        confirmedUnknown: { true: "Delivery unknown, resent", false: null },
        regNoSet: { true: "Registration number set", false: "Registration number cleared" },
        optedIn: { true: "Opted in", false: "Opted out" },
        active: { true: "Now visible", false: "Now hidden" },
      } as Record<string, { true: string | null; false: string | null }>,
      fields: {
        name: "name",
        composition: "composition",
        dosageForm: "form",
        packLabel: "pack size",
        mrpPaise: "MRP",
        category: "category",
        active: "visibility",
        status: "status",
      } as Record<string, string>, // awaiting owner approval
      // Keys that only repeat what the Record column shows, or a cursor: left out.
      hidden: ["ids", "after", "notificationId", "copyId", "reportedAt"] as string[],
      yes: "yes", // awaiting owner approval
      no: "no", // awaiting owner approval
    },
    actions: {
      "auth.login": "Signed in",
      "auth.logout": "Signed out",
      "rx.upload": "Prescription uploaded",
      "rx.view": "Prescription file opened",
      "rx.approve": "Prescription approved",
      "rx.reject": "Prescription rejected",
      "order.place": "Order placed",
      "order.status": "Order status changed",
      "order.view": "Order opened",
      "order.cod_collected": "COD cash collected",
      "payment.paid": "Payment received",
      "payment.mismatch": "Payment mismatch found",
      "payment.mismatch_resolved": "Payment mismatch resolved",
      "payment.failed": "Payment failed",
      "payment.check_blocked": "Payment check blocked",
      "payment.check_resolved": "Payment check resolved",
      "refund.requested": "Refund requested",
      "refund.processed": "Refund processed",
      "refund.failed": "Refund failed",
      "refund.blocked": "Refund blocked",
      "refund.mismatch": "Refund mismatch",
      "refund.retry": "Refund retried",
      "refund.resolved": "Refund marked as done",
      "return.open": "Return opened",
      "return.decide": "Return decided",
      "return.settle": "Return settled",
      "product.create": "Product added",
      "product.update": "Product edited",
      "product.photos": "Product photos changed",
      "category.update": "Category edited",
      "catalogue.accept": "Catalogue difference accepted", // awaiting owner approval (D24)
      "notify.resend": "Message resent",
      "staff.role": "Staff role changed",
      "staff.status": "Staff status changed",
      "staff.profile": "Staff profile changed",
      "files.sweep": "Stored files swept",
      "account.profile": "Account details changed",
      "account.marketing": "Marketing choice changed",
      "account.channel_add": "Phone or email added",
      "account.channel_change": "Phone or email changed",
      "privacy.export": "Data export made",
      "privacy.request": "Privacy request received",
      "privacy.erase": "Account erased",
      "privacy.refuse": "Erase request refused",
      "retention.run": "Retention run",
      "enquiry.list": "Bulk enquiries viewed",
      "enquiry.handled": "Bulk enquiry marked handled",
    } satisfies Record<AuditAction, string>, // awaiting owner approval
  },
  // Messages: dead letters and an order's messages (D21)
  messages: {
    title: "Messages", // awaiting owner approval
    sub: "Customer messages that did not go out. Resend one only if the customer still needs it.", // awaiting owner approval
    noAccess: "Your role cannot open the messages.", // awaiting owner approval
    deadTitle: "Dead notifications", // plan
    orderTitle: "Messages", // plan
    tableLabel: "Messages, scrollable", // awaiting owner approval
    cols: {
      order: "Order",
      status: "Status",
      message: "Message",
      channel: "Channel",
      problem: "Problem",
      to: "Sent to",
      when: "Created",
      action: "Action",
    }, // awaiting owner approval
    types: {
      order_placed: "Order placed",
      rx_approved: "Prescription approved",
      rx_rejected: "Cancelled: prescription rejected", // build D4
      shipped: "Shipped",
      delivered: "Delivered",
      cancelled: "Cancelled",
      refunded: "Refunded",
      out_of_stock: "Cancelled: out of stock", // NEW (D24 I2)
      returned_to_sender: "Cancelled: returned to sender", // NEW (D24 I2)
      on_hold: "On hold", // build D4
    } satisfies Record<NotifyType, string>, // awaiting owner approval
    channels: { sms: "SMS", email: "Email" } satisfies Record<NotifyChannel, string>, // awaiting owner approval
    status: {
      pending: "Waiting",
      sending: "Sending",
      sent: "Sent",
      skipped: "Not needed",
      dead: "Failed",
    }, // awaiting owner approval
    errors: {
      retryable: "Kept failing",
      permanent: "Refused for good",
      no_template: "No template",
      no_channel: "No phone or email to send to",
      outcome_unknown: "Unknown whether it was sent",
      stale: "Too old to send",
      mock_in_production: "Test sender in use",
    }, // awaiting owner approval
    noDestination: "–", // awaiting owner approval
    resend: "Resend", // plan
    resending: "Resending…", // awaiting owner approval
    resent: "Resent", // awaiting owner approval
    cannot: "Cannot resend", // awaiting owner approval
    cannotHint: "A message is not resent after 48 hours or after three resends.", // awaiting owner approval
    cannotSmsOff: "Cannot resend (SMS is off)", // NEW, SMS off: awaiting owner approval
    cannotSmsOffHint: "SMS is turned off, so an SMS is not resent.", // NEW, SMS off: awaiting owner approval
    confirm: "I checked that the customer did not get this message.", // ruling R7
    resendDone: "A copy was queued and will go out shortly.", // awaiting owner approval
    resendFailed: {
      not_dead: "This message is no longer failed. Refresh the list.",
      sms_off: "SMS is turned off, so this message cannot be resent.", // NEW: awaiting owner approval
      stale: "This message is too old to resend.",
      already_resent: "This message was already resent.",
      resend_limit: "This message was resent three times already.",
      confirm_required: "Tick the box to confirm the customer did not get it.",
      not_found: "This message was not found.",
      resend_unconfirmed:
        "We could not confirm the resend. Wait a minute and refresh before trying again.",
      // The limiter is the staff member's shared 300-an-hour bucket, not a count of resends.
      rate_limited: "Too many staff actions in a short time. Wait a few minutes, then try again.",
      forbidden: "Your role cannot resend messages.",
      server: "Something went wrong on our side. Refresh the list before you try again.",
      network: "The message could not be resent. Check your connection and try again.",
      refused: (code: string) => `The message could not be resent (${code}).`,
    }, // awaiting owner approval
    empty: "No failed messages.", // awaiting owner approval
    emptyOrder: "No messages were sent for this order.", // awaiting owner approval
    count: (n: number) => `${n} ${n === 1 ? "message" : "messages"}`, // awaiting owner approval
    more: "Load more", // awaiting owner approval
    refresh: "Refresh", // awaiting owner approval
    loading: "Loading the messages…", // awaiting owner approval
  },
  // Bulk-order enquiries (B1 part 2); all awaiting owner approval
  enquiries: {
    title: "Enquiries",
    sub: "Bulk-order enquiries from the store's form. Reply by phone or email, then mark each one handled.",
    statusLabel: "Show",
    statuses: { new: "New", handled: "Handled" },
    tableLabel: "Bulk-order enquiries",
    cols: {
      when: "Received",
      buyer: "Buyer",
      request: "Request",
      email: "Inbox email",
      action: "Action",
    },
    product: (slug: string) => `Product: ${slug}`,
    removed: "removed (privacy request)",
    emailStates: {
      queued: "Waiting to send",
      sent: "Sent",
      failed: "Failed",
      not_sent: "Not sent",
    },
    emailHint: {
      failed: "The inbox email failed. Reply from this list.",
      not_sent:
        "No email went to the inbox (too many enquiries that hour, or no inbox set). Reply from this list.",
    },
    markHandled: "Mark handled",
    markFor: (name: string) => `for ${name}`,
    marking: "Marking…",
    handledBy: (when: string, name: string) => `Handled ${when} by ${name}`,
    handledDone: "Marked handled.",
    actionFailed: {
      stale:
        "Someone changed this enquiry while you were looking at it. The row now shows its latest state.",
      forbidden: "Your role cannot mark enquiries handled.",
      not_found: "This enquiry no longer exists (it may have expired or been erased).",
      rate_limited: "Too many changes in a short time. Wait a few minutes, then try again.",
      server: "The server could not mark it handled. Try again in a moment.",
      noAnswer:
        "No answer from the server. Check your connection, then refresh to see whether it was marked.",
      other: "The enquiry could not be marked handled. Try again.",
    },
    noAccess: "Your role cannot open enquiries.",
    retry: "Try again",
    empty: { new: "No new enquiries.", handled: "No handled enquiries." },
    loading: "Loading the enquiries…",
    count: (n: number) => `${n} ${n === 1 ? "enquiry" : "enquiries"}`,
    more: "Load more",
    refresh: "Refresh",
  },
} as const;
