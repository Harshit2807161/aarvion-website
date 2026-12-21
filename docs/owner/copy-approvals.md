# Copy awaiting owner approval

**2026-12-19: the owner approved every sentence in this file as of that date** (ticked below), except the Hindi claim terms, which the owner will supply. New sections added after that date still need approval.

Customer-facing sentences the build wrote itself: they are not word for word from the approved
prototype or the brief. Each one is live in the code at the path given. To approve, reply with
the item, or give the replacement wording. An agent then changes the string at that path and
ticks it here in the same PR.

Each phase adds its own section. The KR8 finish review (2026-11-29) consolidated the cart and
prescription strings below.

## Phase K+R: cart

**`src/components/cart/cart-copy.ts`**
- [x] `summary.updating`: "Updating totals…" (also used by the /cart dock and the drawer)
- [x] `page.otcHead`: "Medicines without a prescription" (only shown when the cart has such a line)
- [x] `page.loading`: "Loading your cart…"
- [x] `page.pricePending`: "Price updating…"
- [x] `page.qty`: "Qty", as in "Qty 2"
- [x] `drawer`: "Close cart", "View cart", "Find your medicine by brand or salt, then add it here.", "Browse medicines" (from the prototype, listed for approval)

**`src/components/cart/cart-sentences.ts`** (loaded on every page)
- [x] `opening`: "Opening cart…"
- [x] `productLimit`: "You can order up to 10 packs of <name>."
- [x] `orderLimit`: "An order can hold up to 20 packs."
- [x] `inCart`: "<name>: N in cart"
- [x] `removed`: "<name> removed from cart"

**`src/components/cart/cart-sync.tsx` (`COPY`)**
- [x] "A medicine in your cart is no longer available, so it was removed."
- [x] "Your cart was full, so some packs weren’t added."
- [x] "We couldn’t update your cart. Check your connection and try again."
- [x] "That medicine isn’t available right now."
- [x] "You can order up to 10 packs of one medicine."
  - This is a second wording of `productLimit` above. **Pick one**; it then becomes the only sentence (KR8 M12).
- [x] `signedOut`: "You’ve been signed out. Sign in again to see your cart." (spoken when a signed-in cart call answers 401; the server keeps the cart for the next sign-in, so it does not say "cleared")

## Phase K+R: prescriptions

**`src/components/rx/rx-copy.ts`**
- [x] `patientInvalid`: "Enter the patient’s name, at least 2 letters."
- [x] `patientTooLong`: "Enter a name of 80 characters or fewer."
- [x] `sentFor(name)`: "Prescription for <name> sent for review."
- [x] `sendAgainIn(t)`: "You can send it again in <t>."
- [x] `busy`: "We couldn’t check your file just now. Try again in a minute."
- [x] `unconfirmed(t)`: "We couldn’t confirm your upload. Wait <t>, then send it again or check your prescriptions."
- [x] `unknown`: "We couldn’t confirm that upload. Check your prescriptions before you send it again."
- [x] `signIn`: "Sign in to send your prescription. Your file is still here."
- [x] `signedIn`: "Signed in. Press Send for review."
- [x] Rejection reasons (`reasons`). The customer sees these, so please confirm each:
  - unreadable: "We couldn’t read the prescription clearly."
  - outdated: "The prescription is more than 6 months old."
  - incomplete: "The doctor’s name, registration number or signature is missing."
  - patient_mismatch: "The patient’s name doesn’t match the prescription."
  - not_prescription: "This file isn’t a prescription."
  - other: "A pharmacist couldn’t approve it."

**`src/components/rx/rx-page-copy.ts`**
- [x] `loading`: "Loading your prescriptions…"
- [x] `loadFailed`: "We couldn’t load your prescriptions. Check your connection and try again."
- [x] `retry`: "Try again"
- [x] `approvedPlain`: "Approved" (fallback only)
- [x] `expired`: "Expired" (fallback only)

## Phase N: notifications

Pinned in `src/server/notifications/templates.ts`. The SMS texts are registered with DLT word for
word, so please approve them before registration (a change afterwards is a new registration).
Sentences marked "built" were written by the build; the rest are from the brief.

**SMS (`DLT_TEXT`)**
- [x] `otp`: "{#var#} is your Aarvion login code. It expires in {#var#} minutes. Do not share it with anyone. - Aarvion"
- [x] `order_placed` (built; OTC-only orders get it too, so it names no prescription): "Aarvion: we have received your order {#var#}. Track it here: {#var#}"
- [x] `rx_approved`: "Aarvion: your prescription for order {#var#} is approved and the order is confirmed. We will pack it next. Details: {#var#}"
- [x] `rx_rejected` (built; the brief's text said the prescription could not be approved, but an order with no prescription can be put on hold too): "Aarvion: order {#var#} is on hold and needs your attention. See what to do next: {#var#}"
- [x] `shipped`: "Aarvion: order {#var#} has shipped with {#var#}, AWB {#var#}. Details: {#var#}"
- [x] `delivered`: "Aarvion: order {#var#} has been delivered. Details: {#var#}"
- [x] `cancelled`: "Aarvion: order {#var#} is cancelled. Details: {#var#}"
- [x] `refunded`: "Aarvion: the refund for order {#var#} has been processed. It can take 5-7 working days to reach your account. Details: {#var#}"

**Email (subject, then the sentences; every email then has "View order <number>" and the footer)**
- [x] `order_placed` (built; an order with no prescription gets it too, so no prescription and no promise of approval): "We have received your order <number>"; "Your order has been received. You can follow it on the order page."
- [x] `rx_approved`: "Order <number> is confirmed"; "Your prescription is approved and the order is confirmed. We will pack your medicines next."
- [x] `rx_rejected` (built): "Order <number> is on hold"; "Your order is on hold. The order page says what to do next. If you have a question, contact us."
- [x] `shipped`: "Order <number> has shipped"; "Your order has shipped." (built); "Courier: <courier>, AWB <awb>."; link "Track with <courier>" (only when the courier gave an https link)
- [x] `delivered`: "Order <number> has been delivered"; "Your order has been delivered." (built)
- [x] `cancelled`: "Order <number> is cancelled"; "Your order is cancelled." (built)
- [x] `refunded`: "Refund processed for order <number>"; "Your refund has been processed. It can take 5-7 working days to reach your account." (built)
- [x] Footer: "This is a service message about your Aarvion order." then "Aarvion Pharmaceuticals"

**Removed by ruling, to come back in Phase N:** "We’ll text you when it’s done." It was taken out of the "Under review" explanation because notifications do not exist yet.

## Phase O: checkout, prescription step (O16)

**`src/components/checkout/checkout-copy.ts` (`CHECKOUT_COPY.rx`)**
- [x] `sent(name)`: "Prescription for <name> sent for review." (same words as R6's `sentFor` above; approve both together)
- [x] `rejectedWhy`: "The pharmacist couldn’t accept this prescription." (why a rejected saved prescription can't be chosen)
- [x] `formLoading`: "Loading the upload form…"
- [x] `formFailed`: "We couldn’t load the upload form. Check your connection and try again."

## Phase O: checkout, address step (O15)

Added late (the O16 review noticed the address step's new strings were never listed).

**`src/components/checkout/checkout-copy.ts` (`CHECKOUT_COPY.address`)**
- [x] `saving`: "Saving…"
- [x] `tooLong(max)`: "Use <max> characters or fewer."
- [x] `badChars`: "Remove any characters that can’t be printed, such as invisible ones."
- [x] `limit`: "You have 10 saved addresses, the most we keep. Choose one of them."
- [x] `rateLimited(sec)`: "You’ve saved addresses too often. Try again in <n> minutes." ("1 minute", or "a few minutes" when the server gives no wait)
- [x] `signedOut`: "You’re signed out. Sign in again, then save the address."
- [x] `signIn`: "Sign in"
- [x] `rejected`: "Some of what you entered wasn’t accepted. Check each field and try again."
- [x] `forbidden`: "We couldn’t save that from this page. Reload the page and try again."
- [x] `failed`: "We couldn’t save that address. Check your connection and try again."

## Phase O: checkout, payment and review steps (O17)

**`src/components/checkout/checkout-copy.ts` (`CHECKOUT_COPY.railDone`)**
- [x] `railDone`: "done" (the prototype's word; read after the label of a completed step on the progress rail, for example "Address, done")

**`src/components/checkout/checkout-copy.ts` (`CHECKOUT_COPY.pay`)**
- [x] `codOnlyOver(limit, total)`: "Cash on delivery is available for orders up to <₹5,000>. This order is <₹X>; remove some packs to place it." (online payments off, order over the COD limit; no Continue)

**`src/components/checkout/checkout-copy.ts` (`CHECKOUT_COPY.review`)** (shown once the review step is on the page, O17 part 4)
- [x] `priceChanged(total)`: "The total changed to <₹X> because a price was updated. Check it and place the order again."
- [x] `rxProblem`: "The prescription you chose can’t be used for this order. Choose another or upload a new one."
- [x] `gateway`: "We couldn’t start the payment just now. Try again in a minute."
- [x] `tooOften`: "You’ve tried to place an order too many times. Try again in an hour."
- [x] `signedOut`: "You’re signed out. Sign in again, then place the order."
- [x] `failed`: "We couldn’t place your order. Check your connection and try again."
- [x] `removed`: "A medicine in your cart is no longer available, so it was removed." (same words as the cart's notice above; approve both together)

**Owner decisions pending (not new strings; the code keeps the brief's wording until you decide)**
- [x] The place button says "Place order" (the brief). The prototype's script says "Pay ₹X and place order" (online) or "Place order, pay on delivery" (COD). Which one?
- [x] The pharmacist note ("We confirm your order once a pharmacist has checked your prescription against this order." and, with online payments on, " If it can’t be approved, we cancel the order and refund anything you paid.") is shown only when the order needs a prescription. Keep it that way?

## Phase D: staff admin frame (D14)

Staff-facing, not customer-facing; listed here so the owner approves them with the rest.

**`src/components/admin/admin-copy.ts` (`ADMIN_COPY.gate`)**
- [x] `loading`: "Loading the staff admin…"
- [x] `loadFailed`: "The staff admin could not be loaded. Check your connection and try again."
- [x] `retry`: "Try again"
- [x] `signInHelp`: "Use the phone number or email on your staff account."
- [x] `signIn`: "Sign in"
- [x] `noAccess`: "This account has no staff access." (the plan's wording)
- [x] `noAccessHelp`: "If you should have access, ask an administrator to add you, then sign in again."
- [x] `backToStore`: "Back to the store"

**`src/components/admin/admin-copy.ts` (`ADMIN_COPY.idle`)**
- [x] `expired`: "You were signed out after 30 minutes without activity." (the plan's wording)

## Phase O: the order page (O18)

**`src/components/orders/order-copy.ts` (`ORDER_COPY`)**; prototype strings (the headlines "We’re checking your prescription", "Your order is on its way", "Delivered", "We need a new prescription", "Order cancelled", the timeline titles, the cancel dialog and its five reasons, "Order status", "Items", "Payment", "Delivery address", "Prescription") are used as written. Not in the prototype:
- [x] `head.rx.sub`: the prototype's "They’re checking that your prescription covers each medicine." then, by the channels the customer has verified (N10): "We’ll text and email you when your order is approved, then pack your medicines." (both), "We’ll text you when…" (phone only), "We’ll email you when…" (email only); with neither, no message is promised and the line says "When your order is approved, we pack your medicines." (NEW). The no-prescription "placed" line below does not say how the customer will hear
- [x] `head.placed`: "We’ve got your order" / "We’ll confirm it shortly, then pack your medicines." (placed, no prescription to check)
- [x] `head.awaitingPayment`: "Waiting for your payment" / "Your order is saved. Pay to place it: an order that is not paid within 60 minutes is cancelled."
- [x] `head.confirming`: "Confirming your payment" / "We’re waiting for the payment to be confirmed. This can take a few minutes. You don’t need to pay again."
- [x] `head.confirmed`: "Order confirmed" / "Your order is approved. We pack it next."; `head.packed`: "Packed" / "Your order is packed and will ship soon."
- [x] `head.shipped.sub`: "Shipped on <date> with <courier>. Track it below." (the prototype's sentence with the real date and courier); `head.delivered.sub`: "Delivered on <date>." (without the prototype's invoice clause: no invoice exists yet)
- [x] `head.cancelled`: "<₹X> is on its way back to the account you paid from. It takes 5–7 working days." (prototype), "<₹X> was refunded to the account you paid from." and "Nothing was charged." (cash on delivery only); for an online order cancelled before its payment was confirmed (money may have been taken) "If a payment has already been taken, it goes back to the account you paid from in 5–7 working days." (the same sentence as the cancel dialog)
- [x] `status.steps.awaitingPayment` "Waiting for payment", `status.steps.cancelled` "Cancelled" (a system or staff cancel; a customer's is the prototype's "Cancelled by you"), `status.unpaid(amount)` "<₹X> to pay online", `status.notPaid` "The payment was not completed in time.", `status.track` "Track shipment", `status.inProgress` ", in progress" (read by screen readers after the title of the step the order is at now; there is no visible change)
- [x] `status.superseded` (added by the O21 finish review): "Replaced by a newer order" (the line under "Cancelled" when placing a new order from the same cart replaced an unpaid online order; the customer never cancelled it)
- [x] `payment`: tags "Cash on delivery", "Paid online", "Awaiting payment", "Confirming payment", "Refund in progress", "Refunded", and "Payment not confirmed" (an online order cancelled before its payment was confirmed; the tags are the brief's words, not the prototype's); notes "Paid online through Razorpay." (the prototype says "by UPI"; the order does not record the method), " If the pharmacist can’t approve this order, you get a full refund." (prototype, only while a prescription is still to be checked), "Not paid yet. Pay now to place the order.", "The payment was sent. We’re waiting for the gateway to confirm it."
- [x] `actions`: "Re-order" (the brief; the prototype says "Order these again"), "Pay now", "Opening Razorpay…", "We couldn’t open the payment. Try again in a moment.", "This order can’t be paid now. We’ve refreshed it.", "Added to your cart.", "View cart", "Some packs did not fit: one order holds up to 20 packs.", "A medicine that is no longer sold was not added.", "We couldn’t add these to your cart. Try again.", "Check again", "Adding to your cart…" (the busy label)
- [x] `hold`: the prototype's note, with the payment half only for an online order: "Your order is on hold. <the rejection reason> The pharmacist couldn’t approve it, so nothing has been packed." then " Your payment is safe: upload a valid prescription to continue, or cancel for a full refund." (online) or " Upload a valid prescription to continue, or cancel the order." (cash on delivery)
- [x] `cancel`: the lead "You can cancel until the order is packed." then (prototype) " <₹X> goes back to the account you paid from in 5–7 working days." (paid), " Nothing has been charged." (cash on delivery), and for an online order not confirmed paid " If a payment has already been taken, it goes back to the account you paid from in 5–7 working days."; "This order is already being packed, so it can’t be cancelled here. Contact us for help."; "We couldn’t cancel the order. Try again."; "Order cancelled." (announced, with " Your refund has started." for a paid online order); "Choose a reason to cancel."; "Cancelling…" (the busy label); "Keep the order and close" (the close button's label)
- [x] `loading`: "Loading your order…"; `paid`: "Payment confirmed. Your order is placed." (announced once when a confirming payment lands)
- [x] `statusLabel` (the tag on the status panel): "Awaiting payment", "Confirmed", "Packed"; the others are the prototype's ("Pharmacist check", "On hold", "Shipped", "Delivered", "Cancelled")
- [x] `rx.none`: "No prescription needed" (the Prescription box of an order with none to show)
- [x] `notFound`: "We couldn’t find this order." with "See your orders" (to `/account/orders`, built in O19); `signIn`: "Sign in to see your order."; `failed`: "We couldn’t load your order. Check your connection and try again."

- [x] NEW `cancel.checkingPayment`: "We’re checking your payment. Please try again in a few minutes." (the ruling's wording: a cancel of an unpaid order whose payment Razorpay could not be asked about; nothing changed)
- [x] NEW `cancel.paymentReceived`: "Your payment has just come through, so your order is placed. You can still cancel it for a full refund." (the cancel found the payment captured: the order is placed, not cancelled)

- [x] NEW (checkout review, `CHECKOUT_COPY.review.earlierPaid`): "Your earlier order for this cart has just been paid, so there is nothing to pay again." with the link "See order <number>" (placing the cart again found the earlier unpaid order paid)

## Phase O: the order list (O19)

**`src/components/orders/order-copy.ts` (`ORDER_COPY.list`)**; the rows are the prototype's (`account.html?state=account-orders`: the number, the items, "Placed <d MMM yyyy>", the total, and the tags "Pharmacist check", "Delivered", "Cancelled"). Not in the prototype:
- [x] The tags "Awaiting payment", "On hold" (the order page's panel tag, as above), "Confirmed", "Packed" and "Shipped" for the statuses the prototype's three examples do not show
- [x] Page title "Your orders" (the brief's; the prototype's panel heading is "Orders")
- [x] `signInTitle`: "Sign in to see your orders" with the button "Sign in"
- [x] `emptyTitle`: "No orders yet" with "Browse medicines" (to the home page's medicines section)
- [x] `loading`: "Loading your orders…"; `failed`: "We couldn’t load your orders. Check your connection and try again." with "Try again"
- [x] `capped`: "Showing your 50 most recent orders" (O21 finish review: the line under the list when older orders exist)

**`src/components/cart/cart-copy.ts` (`CART_COPY.page.reorder`)**
- [x] "Reorder a past order" on the empty cart, to the order list (the prototype's words; the prototype's refresh icon is left out)

## Phase D: staff admin frame, later strings (D14 parts B and C)

**`src/components/admin/admin-copy.ts`**
- [x] `signOutFailed`: "Signing out did not finish, so you are still signed in. Try again." (shown when the sign-out request fails)
- [x] `retry`: "Try again" (top-level, beside `signOutFailed`)
- [x] `dashboardSub`: removed in D15 (the dashboard now shows today's date under its title); nothing to approve

## Phase D: staff dashboard and admin 404 (D15)

**`src/components/admin/admin-copy.ts` (`ADMIN_COPY.dashboard`, `ADMIN_COPY.notFound`)**. Wording from the plan or prototype is used as written; these are mine:
- [x] `dateLine`: "Saturday, 12 December 2026." (today in India, under the title; replaces the prototype's example-data line)
- [x] `loadFailed`: "The dashboard could not be loaded. Check your connection and try again."
- [x] `todayNote`: "Counts every order placed today, including unpaid and cancelled ones." (under "N online, M COD": today's count includes `pending_payment` and cancelled orders, so it is larger than the orders worth packing)
- [x] `attentionEmpty`: "Nothing needs attention."
- [x] Needs-attention labels: "Payment mismatches", "Unpaid orders that cannot be checked", "Refunds blocked", "COD cash to collect", "Open returns", "Failed messages" (the plan names only the section, "Needs attention", and its links)
- [x] `notFound`: "Page not found", "There is no admin page at this address. Check it for typing mistakes, or go back to the dashboard.", "Back to the dashboard"
- Kept from the prototype: "Rx awaiting review", "Orders to pack", "Orders to ship", "Today's orders", "Oldest waiting <age>", "Queue is clear", "No prescriptions waiting.", "Nothing to pack.", "Review", the table headings. From the plan: "Prescriptions waiting longest", "Open queue", "Ready to pack", "Open orders", "Needs attention", "Refresh", "N online, M COD".

## Phase D: prescription viewer (D16)

**`src/components/admin/admin-copy.ts` (`ADMIN_COPY.viewer`)**
- [x] `title`: "Prescription file" (the frame's and the image's accessible name; the plan's); `scrollLabel`: "Prescription file, scrolls when zoomed" (D24: the name of the image's scrolling box, a tab stop); `loading`: "Loading the prescription…"; `rendering`: "Drawing the pages…" (until the PDF frame has drawn)
- [x] `failed`: "The prescription file could not be loaded. Check your connection and try again."; `notFound`: "This prescription file was not found."; `rateLimited`: "Too many prescription files were opened this hour. Wait a few minutes, then try again."
- [x] `unshown`: "This file could not be shown. Ask the customer for a new upload." (the frame failed or took over 30 s; given in the D16 fix-round ruling); `truncated`: "Showing the first N of M pages." (given in the same ruling)
- [x] `zoomLabel`: "Zoom"; `fit`: "Fit"; `zoom100`: "100%"; `zoom200`: "200%" (the image zoom buttons)

## Phase D: staff orders list (D18 part A)

**`src/components/admin/admin-copy.ts` (`ADMIN_COPY.orders`, and `ADMIN_COPY.dashboard.confirm`)**. Wording from the prototype is used as written ("Orders", "Open an order for its timeline and the next allowed step.", the table columns, "Payment", "No orders match.", "Clear a filter or the search to see more."). These are mine:
- [x] Dashboard cell: "Orders to confirm" (placed orders with no prescription or a valid approved one, which a staff member must confirm; links to the list of exactly those)
- [x] Filters: "Unpaid" (status button), the "Order number" search with "Find", its placeholder "AAR-2026-00041" and the error "Enter the full order number, like AAR-2026-00041.", the "Queue" select and its options ("Unpaid orders that cannot be checked", "Refunds blocked", "Refunds waiting", "COD cash to collect", "Open returns", "Orders to confirm")
- [x] List: "Awaiting payment" (status chip), the Rx chips "Under review" and "Expired", the payment words "Unpaid", "To collect", "Collected", "Refund due", "Refunded" beside Online or COD, "Showing N orders", "Load more orders", "Loading orders…", "The orders could not be loaded. Check your connection and try again."

## Phase D: staff order detail (D18 part B)

**`src/components/admin/admin-copy.ts` (`ADMIN_COPY.orders`, detail strings)**. Wording from the prototype is used as written ("Status timeline", "Order placed"-style steps "Confirmed", "Packed", "Shipped", "Delivered", "Cancelled", "Shipment", "Courier", "AWB", "Tracking page", "Placed <date>", "Items", "Medicine", "Qty", "Amount", "Payment and prescription"). These are mine:
- [x] Detail: "All orders", "This order could not be loaded. Check your connection and try again.", "There is no order with this number.", "Working…", "Order history", "Payment received", "Awaiting payment", the actors "Customer", "Staff", "System", the reasons in words ("Prescription query", "Prescription rejected", "Prescription revoked", "Prescription not approved", "Customer asked to cancel", "Out of stock", "Cannot deliver to this address", "Payment not completed", "Other")
- [x] Hold: "If this is not resolved, the order is cancelled and refunded on <date>."
- [x] Totals and panels: "MRP total", "Discount", "Delivery", "Free", "Total", "Customer and address", "Cancellation", "Cancelled by <who>: <reason>", "Return", "Return open", "Return approved", "Return rejected", "Other orders from this customer", "Possible duplicate: same cart"
- [x] Payment: "Paid", "Cash", "Refund", "Blocked", "Not collected yet", "Collected <date>", the refund words "Refund requested", "Refunded", "Refund will be retried automatically", "Refund blocked: needs staff" (the plan's four), "Refund waits while the order is on hold", the block reasons ("the gateway shows a different amount", "the payment is already refunded", "the gateway refused the refund", "online payments are switched off"), "The gateway could not be asked about this payment: needs staff.", "Open the queues"

## Phase D: staff order actions (D18 part C)

**`src/components/admin/admin-copy.ts` (`ADMIN_COPY.orders`, action strings)**. Wording from the prototype or the plan is used as written ("Next steps", "Mark shipped", "Not yet", "Cancel order", "Note (optional)", "Cash collected?", "Operations or Admin role needed to change orders."; the plan's words are still listed below where they await approval). These are mine or the plan's:
- [x] Buttons: "Confirm order", "Put on hold" (with the line "Reason: Prescription query"), "Mark packed", "Ship order", "Mark delivered", "Mark cash collected", "Cancel this order", "Keep this order", "Nothing more to do on this order."
- [x] Ship form: "Courier" with "Choose one or type another." (suggestions Delhivery, Blue Dart, DTDC, India Post, Ekart), "AWB", "Tracking link (https)", "The customer gets the courier and AWB by SMS and email, and this link by email only." (the prototype said SMS and email for the link, but the SMS carries only our order link), and the errors "Courier can use letters, numbers, spaces, dots, & and hyphens, up to 30.", "Enter the AWB.", "AWB can use letters, numbers and hyphens, 4 to 30 once spaces are removed.", "The tracking link must start with https:// and be a plain web address."
- [x] Delivery form (COD): "Cash collected?" (plan), "Yes, cash collected", "No, not yet", "Say whether the cash was collected.", "Confirm delivery"
- [x] Cancel form: "Reason" starting on "Choose a reason" (nothing is preset), "Choose a reason for the cancellation.", "The note has invisible or special characters (such as line breaks). Remove them and try again." (NEW), "The note was not accepted. Remove any invisible or special characters and try again." (NEW), and the reasons "Customer asked to cancel", "Out of stock", "Cannot deliver to this address", "Prescription not approved", "Payment not completed", "Other"
- [x] Results: "Order confirmed.", "Order put on hold.", "Order marked as packed.", "Order marked as shipped.", "Order marked as delivered.", "Cash recorded as collected.", "Order cancelled." followed by the refund outcome ("Refund requested.", "Refunded.", "Refund will be retried automatically.", "Refund blocked: needs staff.": the plan's four)
- [x] Errors: "This order changed while you were looking at it. Check it and try again." (plan), "This order cannot take that step now. Check it and try again.", "The prescription on this order is not valid now. Check it before going on.", "This order is not paid yet.", "Cash can only be collected on a cash on delivery order.", "The cash for this order is already recorded.", "This order has no prescription to query.", "You do not have access to change orders.", "Too many changes in a short time. Wait a minute and try again.", "That did not work. Check your connection and try again." (only when the request got no answer), "The server did not accept this action. Reload the order and try again.", "This page could not be verified. Reload it and sign in again if it keeps happening.", "This order no longer exists. Go back to the orders list.", "The note is too long. Shorten it and try again.", "Something went wrong on our side. Try again in a moment.", "Another change to this order was saved at the same moment. Check it and try again.", "The server refused this action (<code>). Reload the order and try again." (an unrecognised refusal names its code), the NEW words for a failed read of the order: after an action "The order could not be read again: something went wrong on our side. Try again in a moment.", "The order could not be read again (<code>).", "Too many requests in a short time. Wait a minute and try again.", "The order could not be read again. Check your connection and try again." each followed by "The change above was saved." only when the action itself succeeded; on the first load "This order could not be loaded: something went wrong on our side. Try again in a moment." and "This order could not be loaded (<code>)." (the connection wording stays only for no answer)

## Phase D: therapeutic-claims list (admin write path)

**`src/lib/claims.ts` (`THERAPEUTIC_CLAIMS`)**: awaiting owner/legal approval. The admin API refuses staff-edited shopper-visible text (product name, dosage form, pack, composition, category name) that matches any of these, after the text is normalised (NFKD; every combining mark except an Indic mark on an Indic letter, zero-width characters, soft hyphens, variation selectors and Hangul fillers removed; Devanagari vowel signs and virama kept; a mark that follows no letter is refused at write). Staff text that holds one of those invisible characters (a ZWJ or ZWNJ between two Indic characters is allowed; other spaces than U+0020, line breaks, tabs, control and unassigned characters are refused too) is refused outright (400 `invalid_request`), so none is ever stored. Matching is whole-word and case-insensitive.
- [x] cure, cures, cured, curing, curative
- [x] heal, heals, healed, healing
- [x] treat, treats, treated, treating; "treatment of", "treatment for"
- [x] prevent, prevents, prevented, preventing; "prevention of", "prevention for"
- [x] reverse, reverses, reversed, reversing
- [x] miracle, miracles, miraculous
- [x] "permanent relief", "permanent cure", "permanently relief"
- [x] "guaranteed result", "guaranteed results"
- [x] "100% effective" (also safe, natural, cure, relief)
- [x] "no side effects", "no side-effects"
- [x] **Borderline wording to rule on.** The list refuses all of these today; say which should be allowed (for example by a brand-name exception): "For the treatment of …", "Prevents moisture", "Keep away from children to prevent …", "Q-Cure 10", "Cure-X", "Heal-Pro", "Reverse osmosis", "Treated water". (Words inside a longer word, such as "Healix", "Curetab" or "Procure", already pass.)
- [ ] **Pending (owner): Hindi and transliterated terms are not covered yet.** Please send the Hindi (Devanagari) and Roman-script words and phrases to add (for example for cure, treatment, miracle and "no side effects"), and say if any English word above is too strict.

## Phase P: account

**`src/components/account/account-copy.ts` (`ACCOUNT_COPY`)**; the rail label "Your account" and the five labels (Profile, Addresses, Prescriptions, Orders, Privacy) are the prototype's. Not in the prototype:
- [x] `title`: "Your account" (the band's heading, the plan's static wording; the prototype's "Hello, <name>" needs the session, and the shell is static)
- [x] `signedOutTitle`: "Sign in to see your account"; `signIn`: "Sign in"
- [x] `loading`: "Loading your account…"; `failed`: "We couldn’t load this. Check your connection and try again."; `retry`: "Try again"
- [x] The profile section (`/account`). From the prototype (account.html `#panel-profile`, flows.js), verbatim: "Profile", "Your name and how we reach you.", "Full name", "Save changes", "Enter your full name.", "Profile saved", "Sign-in and updates", "Mobile", "Email", "Verified", "Not added yet", "You can sign in with either one. Each changes only after we verify it with a code." Not in the prototype (the plan's wording, which the owner approves):
  - `nameInvalid`: "Enter your full name, at least 2 letters." (the server refused the name)
  - `saving`: "Saving…" (the Save changes button while the save runs)
  - `saveRateLimited`: "Too many changes in a short time. Try again in <wait>." (<wait> as the login screens say it: "2 minutes", "1 hour")
  - A failed save with no connection uses the login line "Something went wrong. Check your connection and try again."
- [x] Adding or changing a mobile or email (`ChannelRow`, `ACCOUNT_COPY`). From the prototype (account.html, flows.js), verbatim: "Change", "Add email", "New mobile number", "Email address", "Send code", "Cancel", "Code sent to", "Verify", "Enter the new 10-digit mobile number.", "That code doesn’t match. Check it and try again.", "Mobile number changed and verified", "Email added and verified", "We sent a 6-digit code to <value>.". From the plan: "Add mobile", "Mobile number added and verified", "Email changed and verified", the sentence "We signed you out on other devices." (added after a change, so the toast reads "Mobile number changed and verified. We signed you out on other devices."), "That’s already your number.", "That’s already your email.", "This number is linked to another Aarvion account.", "This email is linked to another Aarvion account." Reused from the login screens: the field errors, "Enter all 6 digits of the code.", "Too many codes requested. Try again in <wait>." (asking for a code), "Too many wrong codes, so this code no longer works. You can ask for a new one in <wait>." (too many wrong tries), "Resend code in", "Send a new code", "New code sent to <value>", the delivery and connection failures. NEW:
  - `reauth`: "For your security, sign in again first. We’ll send the code once you’re back." Shown when the server wants a sign-in from the last 10 minutes before it adds or changes a phone or email (it applies to adding too); the sign-in dialog opens at once and the code is sent when the same person has signed in.
  - `staffAccount`: "Staff accounts can’t change their sign-in details here. Please ask the Aarvion team." (a staff account asked to add or change a phone or email; staff change them through the team)
  - `verifying`: "Checking…" (the Verify button while it runs; the prototype's wording, new in this place).
  - Not done, and the owner's call: telling the old phone or email about a change needs a new message template.
  - The prototype's optional date of birth and gender fields are not built: the plan's profile is the name only, and the server stores neither.
- [x] The privacy section (`/account/privacy`, `PrivacyPage`, `ACCOUNT_COPY`). From the prototype (account.html `#panel-privacy`, flows.js), verbatim: "Privacy", "Your data and the messages you get from us.", "Messages from Aarvion", "Tell me about new Aarvion medicines by SMS and email", "Sign-in codes and updates about your orders are always sent. This covers everything else, and it’s off unless you turn it on.", and the two toasts "You’ll hear about new Aarvion medicines" and "We won’t send you news about new medicines". The plan's wording, not in the prototype (please confirm each):
  - `agreedTitle`: "What you agreed to"; `termsLink` + `policyLink` + `termsTail`: "Terms of Use and Privacy Policy (version <v>), accepted <d MMM yyyy>" (the two names are links to the legal pages); `adultLine`: "You confirmed you are 18 or older on <d MMM yyyy>"; `notRecorded`: "Not recorded" (an account with no sign-up consent on file shows no switch)
  - A failed switch change uses `saveRateLimited` ("Too many changes in a short time. Try again in <wait>.") or the login line "Something went wrong. Check your connection and try again."
  - Download and deletion (part B), from the prototype, verbatim: "Download your data", "Get a copy of your profile, addresses, orders and prescription records.", "Delete your account", "We delete your profile, addresses and saved prescriptions. Some records, such as invoices, may have to be kept for as long as the law requires; we’ll tell you which.", "Request deletion", "Delete your account?", "Keep my account", "Requesting…", "Close" (the dialog's close button; the prototype's `aria-label`). The plan's wording (please confirm each):
    - `exportButton` "Download a copy"; `exporting` "Preparing your file…"; `exportLimited` "You can download your data 5 times a day. Try again in <wait>."; `exportFailed` "We couldn’t prepare your file. Please try again." (replaces the prototype's "Request a copy" and "We’ll text a download link": the file is made at once)
    - `deleteDialogBody` "We’ll review your request and finish it within 30 days. You can keep using your account until then."; `deleteStatus` "Deletion requested on <d MMM yyyy>. We’ll finish it within 30 days." **Owner wording question:** "We’ll finish it within 30 days" promises a date, but you may refuse a request (an open order, a legal hold) or take longer. Keep it, or change it to "We’ll review it and tell you the outcome"?
    - `deleteRefusedOrders` "We couldn’t delete your account because an order is still open. Ask again once it’s delivered or cancelled."; `deleteRefusedHead` + `deleteRefusedLink` + `deleteRefusedTail` "We couldn’t delete your account. Contact us for help." ("Contact us" links to /contact)
  - NEW, written by the build: `exportTooLarge` "Your data is too large to download here. Contact us and we’ll send it to you."; `exportReady` "Your file is ready" (a toast when the download starts); `deleteLimited` "You’ve asked a few times today. Try again in <wait>." (3 requests a day); `deleteFailed` "We couldn’t send your request. Please try again."
  - There is no cancel for a deletion request: the server has no way to withdraw one, so the page offers none. Your call if you want one.

**`src/components/rx/rx-page.tsx`**
- [x] The line "A pharmacist checks each one. Approved prescriptions stay valid for 6 months from their date." moves from the band to the section heading, where the prototype has it (`RX_PAGE_COPY.sub`, text unchanged).

**`src/components/account/account-copy.ts`: the addresses section (`/account/addresses`)**
From the prototype (account.html `#panel-addresses`, flows.js), verbatim: "Addresses", "Add address", "<n> of 10 saved. The default is picked first at checkout.", "New address", "Edit address", "Save address", "Cancel", "Default", "Edit", "Set as default", "Remove" (with the screen-reader suffixes " <name>’s address" and ": <name>"), "Address saved", "Address updated", "<name>’s address is now the default", "Address removed" and "Undo". Not in the prototype:
- [x] `noAddresses`: "No saved addresses yet" (the empty book)
- [x] `alreadyRemoved`: "This address was already removed." (a 404 on edit, set as default or remove; the page re-reads the list)
- [x] `undoFull`: "Your address book is full, so the address couldn’t be put back." (Undo met the limit of 10)
- [x] `bookFull`: "You have 10 saved addresses, the most we keep. Remove one to add another." (a save met the limit; the checkout's own sentence says "Choose one of them", which does not fit here)
- [x] `actionFailed`: "We couldn’t do that. Check your connection and try again." (set as default, remove or Undo with no connection); a 429 uses `saveRateLimited`
- [x] The toast of a removed address has no trash icon (the prototype's `ic: "trash"`): the store's icon set has none, so it shows the check.

## Phase D: products pages (D20 part B1: the table)

**`src/components/admin/admin-copy.ts` (`ADMIN_COPY.products`, staff-facing).** The prototype's wording is used as given ("Products", "Selling price is always MRP minus ₹20 and is never stored. MRP edits are written to the audit trail.", the column headings, the filters "Therapy area", "Status", "Needs photo swap", "Needs swap", "Go back"). The lines below are new and wait for your approval; later parts of the page add their own lists here.
- [x] **"Therapy area" is a staff-only label.** Your ruling that shoppers never read "therapy" is about the store; the prototype's staff table and filter use it, and so does this page. Say if staff should read "Category" or "Area" instead.
- [x] Page: `noAccess` "Your role cannot edit products."; `loading` "Loading the products…"; `loadFailed` "The products could not be loaded. Check your connection and try again."; the key hints are the prototype's ("Use the up and down arrow keys to move between rows, Enter to open details." and "Up and down move · Enter edits · Esc closes").
- [x] Hide question: "Hide <name> from the store?" (the plan) with "Shoppers will no longer see it or be able to buy it. You can switch it back on at any time." and the button "Hide product".
- [x] After a switch: "<name> is now active in the store." and "<name> is now hidden from the store."
- [x] The server's refusals, in words (`ADMIN_COPY.products.errors`): `stale` "This product changed since you opened it. Reload to see the latest version." (button "Reload"); `last_active_product` "This is the last active product of a live therapy area, so it cannot be hidden or moved. Switch on another product in that area first."; `invalid_request` "Some values are not allowed. Remove any hidden characters and check that the MRP is between ₹21 and ₹1,00,000."; and the lines for `confirm_required`, `no_change`, `not_found`, `rate_limited`, `forbidden`, a lost connection and any other failure.

## Phase D: products pages (D20 part B2: the edit panel)

**`ADMIN_COPY.products`, the edit panel.** From the prototype, verbatim: the field labels "Name", "Pack", "Composition", the hint "e.g. Strip of 10 tablets", "Add ingredient", "Cancel", "Save changes", "Close panel (Esc)", "Ingredient needed.", "Strength needed.", "Enter the product name.", "Discard your changes?" with "You have unsaved edits to this product." and "Discard changes", and the audit note. New, waiting for your approval:
- [x] Labels: "Dosage form", "Active in the store", "Saving…", "Keep editing"; "<name> saved."
- [x] A product changed by someone else while the panel was open (`stale`): "This product changed since you opened it. Reload to see the latest version (your edits here will be lost), or keep editing to copy them first." with the buttons "Discard my edits and reload" and "Keep editing" (the typed edits are kept until you choose).
- [x] Field errors: "Enter the pack, for example Strip of 10 tablets.", "Enter the dosage form."
- [x] `claims_not_allowed`: "The name makes a claim the store cannot make ("<matched wording>"). Reword it and try again." (the field is "The name", "The pack", "The dosage form" or "The composition").

## Phase D: products pages (D20 part B3: MRP and therapy areas)

**`ADMIN_COPY.products`.** From the prototype, verbatim: "MRP (₹ per pack)", its hint, "Never stored. Always MRP − ₹20.", "Enter an MRP", "Cannot compute yet", the MRP errors, "Change MRP", "Was", "Now". New, waiting for your approval:
- [x] The MRP question: "Change MRP from ₹A to ₹B? That is more than 25%." (the plan) with the prototype's body; "(MRP − ₹20)" after the selling price; "MRP cannot be more than ₹1,00,000."
- [x] Therapy areas panel: "Therapy areas" (button and title), "Rename an area, or change whether shoppers can see it.", "Name", "Shown to shoppers" with "Live", "Coming soon", "Hidden", "Save", "<name> saved."
- [x] Therapy areas, taking a live area off the store (D24 Minor 4): "Take <area> off the store?", "Shoppers will no longer see or buy this area's products until it is live again.", "Go back" (prototype) and "Take it off the store".
- [x] Refusals: "The name must be 2 to 40 characters, with no hidden characters."; "The name makes a claim the store cannot make. Reword it and try again."; "An area cannot go live with no active product. Switch a product on in it first."; "Nothing was changed."; "This area is missing from the store. Reload the page."

## Phase D: products pages (D20 part C: the photo editor)

**`ADMIN_COPY.products`, the photo editor.** The prototype's "JPG, PNG or WebP up to 5 MB. Front of the pack on a plain background." is used with **4 MB**, the server's limit. New, waiting for your approval:
- [x] The swap banner, one sentence per source (saving new photos marks the pack as Aarvion's and clears Needs photo swap): placeholder "This product shows a placeholder image. Add photos of Aarvion's own pack, then save."; Win2Age "These photos show a Win2Age pack. Replace them with photos of Aarvion's own pack."; unbranded "These photos show an unbranded pack. Replace them with photos of Aarvion's own pack." And the note "The current photos and cutout come with the catalogue and are replaced when you save new ones."
- [x] After another change while you work (`stale`): "This product changed while you were working. Your uploaded photos are kept: check them and save again.".
- [x] Labels: "Change photos" (button), "Photos of <name>", "Photos", "Add photos", "Cutout (optional, transparent background)", "Add cutout", "Replace cutout", "Remove cutout", "Photo N", "Move photo N up", "Move photo N down", "Remove photo N", "Remove", "The first photo is the one shoppers see first.", "Photos show" (with Aarvion pack, Win2Age pack, Unbranded, Placeholder), "Save photos", "<name> photos saved.", "Uploading <file>…", "Try again", "A product holds up to 6 photos.", "Add at least one photo of the pack."
- [x] Refusals: "<file> is over 4 MB. Export a smaller image."; "<file> is not a JPG, PNG or WebP image."; "That image is over 25 megapixels. Export a smaller one."; "That is a moving image. Use a still one."; "That file could not be read as an image."; "That file is empty."; "That file clashes with a stored one. Try another export of it."; "The image service is busy. Try again in N seconds."; "A photo is no longer stored. Remove it and upload it again."; "A photo does not belong to this product. Remove it and upload it again."

## Phase D: products pages (D20 part D: Add product)

From the prototype: "Add product", "Schedule", "Prescription required", "Schedule H and H1 medicines always need a prescription.", "Optional for other products.", "Choose an area" (as "Choose a therapy area"). New, waiting for your approval:
- [x] "Added inactive: switch it on from the table when it is ready." (the panel's line) and "<name> added. It is inactive: switch it on from the table when it is ready."
- [x] Labels: "Slug" with "Its web address: lowercase letters, digits and hyphens. Fixed once a photo is added."; "Family slug" with "Joins other strengths of the same medicine. Keep the slug for a new medicine."; "Variant label (optional)" with "For example 50/1000."; "Manufacturer (optional)"; "Marketer"; "Schedule G", "Over the counter"; "Leave empty when the printed MRP cannot be read: ₹404 is used."; "Set a valid slug first: the photos are stored under it."; errors: "Enter the slug: lowercase letters, digits and hyphens."; "Choose a therapy area."; "Enter the marketer."; "Add at least one photo of the pack."; "That slug is already used by another product. Choose a different one."; "Schedule H and H1 medicines always need a prescription."; and the claims lines naming "The slug", "The family slug", "The variant label", "The manufacturer", "The marketer".

## Phase D: products pages (D20 part C2: photo editor follow-up)

- [x] "<n> photo(s) ready" (a screen-reader status line) and "Saved by someone else meanwhile. Saving your list replaces these." (shown after a stale save when another staff member saved photos meanwhile).

## Phase D: products pages (D20 part D2: Add product without a photo)

- [x] **Default MRP.** The Add panel now requires an MRP unless staff tick "Printed MRP not available — use the default (₹404)"; the table marks such a product "₹404 (default)". Say if that wording, or a different default, is wanted.
- [x] "No photo needed: the shared placeholder pack is shown until you add photos in the photo editor." (when "Photos show" is Placeholder) and "The slug could not be checked. Check your connection and try again."

## Phase P: sign out

## Phase D: prescription queue (D17 part A)

**`src/components/admin/admin-copy.ts` (`ADMIN_COPY.rx`, staff-facing).** Wording the prototype or the plan gives is used as given; the lines below are new and wait for your approval.
- [x] Queue: `noAccess` "Your role cannot open prescriptions."; `pdf` "PDF, N pages" (the prototype says only "PDF"); the empty tabs "No approved prescriptions yet." and "No rejected prescriptions yet." (Awaiting review keeps the prototype's "No prescriptions waiting."); `loading` "Loading the prescriptions…"; `loadFailed` "The prescriptions could not be loaded. Check your connection and try again."; `retry` "Try again"; `more` "Load more"; the footer count "N shown, oldest first" and, on the decided tabs, "N shown, newest decision first". There is no search box: the API has none.
- Kept from the prototype: "Prescriptions", "Oldest first. Open one to check the file against the order, then approve or reject.", the three tab labels, the table headings, "Awaiting review", "Approved", "Rejected", "No prescriptions waiting.", "Photo", the key hint "Up and down move · Enter opens".

## Phase D: prescription review page (D17 part B)

**`src/components/admin/admin-copy.ts` (`ADMIN_COPY.rx.review`, staff-facing).** The prototype's wording is used where it has one; the lines below are new and wait for your approval.
- [x] Review page: `loadFailed` "This prescription could not be loaded. Check your connection and try again."; `notFound` "This prescription was not found."; `noOrders` "No orders are linked to this prescription."; the Pack column heading.
- [x] Record of a decision: "Revoked" (after the reason of a revoked approval); "No note"; "This approval has expired. Orders cannot be confirmed, packed or shipped on it."
- [x] Order status words on the review page: Awaiting payment, Placed, Confirmed, Packed, Shipped, Delivered, On hold, Cancelled (D18 may share these).
- Kept from the prototype: "Queue", "Order items", "Decision", "Medicine", "Qty", "Illegible or blurry", "Prescription expired", "Other (explain in the note)" (the reason labels shown for a rejection), the record's "Doctor", "Doctor reg. no.", "Rx date", "Valid until", "Pharmacist", "Checked", "Decided", "Reason", "Note sent", and "Decisions are final here and are written to the audit trail."

## Phase D: prescription decision forms (D17 part C)

**`src/components/admin/admin-copy.ts` (`ADMIN_COPY.rx.review`, staff-facing).** The prototype's and the plan's wording is used where they have one; the lines below are new and wait for your approval.
- [x] Approve form: `validThrough` "Valid through 19 May 2027." (the live last valid day under "Valid until (optional)"); the reason "Doctor's name, registration number, signature or stamp missing" for `incomplete`, "Patient's name does not match the prescription" for `patient_mismatch`, "Not a prescription" for `not_prescription` (the prototype's "Illegible or blurry", "Prescription expired" and "Other (explain in the note)" are used for `unreadable`, `outdated` and `other`; the prototype has no equivalent of the other three, it splits `incomplete` in two).
- [x] Form errors (the first three are close to the prototype's): "Enter the doctor's registration number."; "This prescription is more than 6 months old. Reject it as expired instead."; "Valid until cannot be before the prescription date or today."; "Valid until cannot be more than 6 months after the prescription date."; "Tick the box to confirm you checked the prescription against the orders."; "Choose why the prescription is rejected."
- [x] Consequence lines: "Linked orders that are not yet shipped go On hold." (revoke; the prototype's "Moves the linked orders to Confirmed." and "Linked orders go On hold." are used for approve and reject); the sending state "Sending…".
- [x] Refusals and failures: "The decision could not be sent. Check your connection and try again."; "The decision may not have been saved. Open the prescription again to check, then try again."; "The decision was refused. Check the details and try again."; "One of the dates is not a real date."; "Valid until must be after today and no more than 6 months after the prescription date."; "Another pharmacist has already decided this prescription." (the plan's wording, shown for both 409 answers).
- [x] Cascade report: heading "What happened to the orders"; "Confirmed AAR-…" and "Put on hold AAR-…" (the plan's); "AAR-… moved to <status>"; "No orders needed to move."; "AAR-… was not changed: <why>", where why is one of "it is still waiting for payment.", "it was already on hold, and stays on hold." (D24: a rejection reports an order that was already held), "it has already shipped.", "it has already been delivered.", "its status does not allow this move.", "staff cannot make this move.", "the prescription is not valid for it.", "its payment is not settled.", "it needs a courier and tracking number first.", "it needs a reason first." and the fallback "it was left as it is."
- Kept from the prototype or the plan: "Doctor's name", "Doctor's registration no.", "Prescription date", "Valid until (optional)", "Leave empty to use 6 months from the prescription date.", the attestation "I checked that this prescription covers every medicine in the linked orders and names the patient.", "Note to the customer (optional)", "Shown only on the customer's account page.", "Reason", "Revoke this approval?", "Approve", "Reject", "Revoke", "Moves the linked orders to Confirmed.", "Linked orders go On hold.", "Only a registered pharmacist can decide prescriptions."
- **Not built from the prototype:** the confirm dialog ("Review and approve", "Approve prescription?") and the prototype's "Pharmacist registration no." read-only field. The plan's "Approve" and "Reject" buttons send the decision directly, and the pharmacist's number is taken from their profile by the server. Say if you want the extra confirmation step back.

## Phase D: dashboard carries (D17)

- Dashboard (`ADMIN_COPY.dashboard`): `rxFailed` "The prescriptions could not be loaded. Check your connection and try again." and `packFailed` "The orders could not be loaded. Check your connection and try again." for a table whose own request failed.

## Phase D: staff page (D21 part B)

**`src/components/admin/admin-copy.ts` (`ADMIN_COPY.staff`, staff-facing).** The prototype's staff page lines are used as given: the title, "Everyone signs in with an OTP. Sessions end after 30 minutes idle.", "Read only here. Roles are granted from the command line by an admin, and every change is written to the audit trail.", the column names (the Mobile column is dropped for DPDP minimisation). New lines wait for your approval.
- [x] Staff: "Only an administrator can open the staff list."; "Not yet" (never signed in); the footer count "N staff: a pharmacist(s), b operations, c admin" (the prototype always says "pharmacists"); the load and retry lines.
- [x] A refused load: "Your account can no longer open the staff list." (a 403), "The staff list was refused (<code>)." (any other 4xx, with no Try again), and "none", read aloud for an empty registration number.

## Phase D: approving only a file that was shown (D17 follow-up)

**`src/components/admin/admin-copy.ts` (`ADMIN_COPY.rx.review`).** Ruling from the D17 review: never approve before the pharmacist has seen the prescription.
- [x] `approveWaiting`: "Approve unlocks once the file has been drawn." (beside the disabled Approve button while the file loads or draws)
- [x] `approveReady`: "The file has been drawn. Approve is available." (read out politely, not shown, when Approve unlocks)
- [x] `approveBlocked`: "The file could not be shown, so this cannot be approved. Ask the customer for a new upload." (the file failed; Reject stays available)
- [x] `rateLimited`: "Too many decisions were sent in a short time. Wait a minute, then try again."

## Phase D: queues and returns (D19 part A)

**`src/components/admin/admin-copy.ts` (`ADMIN_COPY.dashboard.queues`, `ADMIN_COPY.orders.queueOptions`, `ADMIN_COPY.queues`, staff-facing).** "When did the customer report it?" is the brief's. These are mine:
- [x] Two new queue names, on the dashboard's "Needs attention" and in the orders list's Queue select: "COD return cash to hand back" (approved COD returns whose cash is not handed back yet) and "Orders on a lapsed prescription" (orders whose approved prescription expired before they shipped)
- [x] Return form: "Open a return", "Reason", "Choose…", the reasons "Damaged", "Wrong item", "Expired", "Date and time in IST.", "Note (optional)", "The customer must have reported it by <date, time> IST, 48 hours after delivery.", "Open return", "Choose a reason.", "Enter when the customer reported it.", "Return opened."
- [x] Refusals, one sentence per server code (shared with the queue actions that follow): "This order changed while you were looking at it. It has been read again: check it and try again.", "Razorpay does not show this payment as refunded yet." (the brief's), "This mismatch was already closed.", "This return has no cash to hand back.", "Razorpay shows a captured payment on this order. Use Check again, which applies it.", "Razorpay has no refund with this id for this payment. Check the id.", "Razorpay has not finished this refund yet. Wait, then try again.", "Razorpay could not be reached. Nothing was changed. Try again in a minute.", "Too many changes in a short time. Wait a minute and try again.", "This order is no longer blocked.", "This refund must not be retried. Mark it refunded instead.", "This refund cannot be marked as refunded.", "Enter the Razorpay refund id.", "Choose why no refund is needed.", "Your role cannot do this.", "This was not found. It may already be closed.", "This return is no longer open.", "This order is not paid, so it cannot be refunded.", "The cash for this order is already recorded.", "This order cannot take that step now.", "This order has no prescription to query.", "This order already has a return.", "Only a delivered order can have a return.", "The report is more than 48 hours after delivery, so a return cannot be opened.", "The report time is before the delivery.", "The report time is in the future.", "That request was not accepted. Reload the page and try again.", "Something went wrong on the server. Reload before you try again.", "That did not work. Check your connection and try again."

## Phase D: queue actions (D19 part B)

**`src/components/admin/admin-copy.ts` (`ADMIN_COPY.queues`, staff-facing).** The button labels are the brief's: "I refunded it in Razorpay", "No refund needed", "Check again", "Cancel unpaid", "Retry refund", "Mark refunded", "Mark COD collected", "Approve and refund", "Approve (COD, refund outside the app)", "Reject". These are mine:
- [x] Buttons: "Mark cash handed back", "Put on hold: Prescription query", "Confirm", "Not now"
- [x] Mark refunded asks: "Record this order as refunded in full (<amount>) with Razorpay refund <rfnd_…>? The server checks it with Razorpay first, and the customer gets a message that the order is refunded."; Retry and Approve and refund name the amount ("Send this <amount> refund to Razorpay again?", "Approve this return and refund <amount> through Razorpay?"); the hold adds "If it was paid, its refund waits while it is on hold, and if nothing is resolved in 7 days the order is cancelled and refunded."
- [x] NEW: "This order's payment is being checked. Use Cancel unpaid, which checks the payment first." (`ADMIN_COPY.orders.errors.use_cancel_unpaid`: the server's answer to a plain cancel of an unpaid order whose payment checks are blocked; the order page does not offer that Cancel)
- [x] Mark refunded on a payment of a different amount: "Record this order as refunded with Razorpay refund <rfnd_…>, for the whole payment Razorpay captured (it differs from the order total)? The server checks it with Razorpay first, and the customer gets a message that the order is refunded."
- [x] "The refund was not sent now. Open the order to see why." (a retry the system did not send); "You have been signed out. Sign in again to go on." (a 401)
- [x] The questions before acting: "Close this mismatch? The server first checks with Razorpay that the payment is refunded in full.", "Close this mismatch without a refund? Only when no money is owed.", "Cancel this unpaid order? The server checks Razorpay for a captured payment first. This cannot be undone.", "Record the cash for this order as collected?", "Approve this return? You hand the cash back yourself, then mark it here.", "Reject this return? The customer is not refunded.", "Record that the customer has the cash back?", "Put this order on hold and ask the customer for a new prescription?"
- [x] "Why is no refund needed?" with "The same payment reported twice", "A test payment", "Other"; "Razorpay refund id" and "Enter the refund id as Razorpay shows it, starting with rfnd_."
- [x] Answers: "Mismatch closed.", "Payment found: the order is placed.", "This payment was already applied.", "The order was cancelled, so this payment is being refunded.", "A payment was found that does not match the order. It is listed under Payment mismatches.", "No payment found. The system will check this order again.", "Order cancelled as unpaid.", "Recorded as refunded.", "Cash recorded as collected.", "Return approved. Hand the cash back, then mark it under COD return cash.", "Return rejected.", "Cash handed back is recorded.", "Order put on hold. The customer is asked for a new prescription.", and for a refund "Refund sent to Razorpay.", "Refunded.", "Razorpay refused the refund again. It stays in Refunds blocked.", "The refund will be retried automatically."

## Phase D: audit trail table (D21 part B2)

**`src/components/admin/admin-copy.ts` (`ADMIN_COPY.audit`, staff-facing).** The prototype's lines are used as given: "Audit trail", When, Who, What, Record, "Append-only. Entries cannot be edited or removed here." and "No entries match.". New lines wait for your approval.
- [x] Filter: "Filter the audit trail" (accessible name), "Any action", "Record type", "Any record", "Record id", the placeholder "Number, slug or id", "Filter", "Clear filter"; the record types Order, Prescription, Product, Category, Account (a user) and Message (a notification); a plain-words label for each audit action (for example "Order status changed", "Refund marked as done").
- [x] Rows: "System", "Customer" and "Former staff member" for who; "recorded with the payment" (shown after the role on a payment's order status row, naming the staff member who captured it); "Show only this record's entries" (the record button's hint); a year after the date when an entry is not from this year; "N entries, newest first" (the prototype says "N of M entries"); "Load older entries"; "Try another action or a record id." under "No entries match."; "Loading the audit trail…"; "The audit trail could not be loaded. Check your connection and try again."; "none", read aloud for an empty cell.
- [x] Record id errors (nothing is sent): "Enter an order number such as AAR-2026-00041.", "Enter the product's slug, such as sacuwin-100, in lower case." (also for a category), "Enter the record's 24-character id.", "Choose a record type first."; and from the server, "That record id is not valid for this record type.".
- [x] Refused loads: "Your account can no longer open the audit trail." (403), "The audit trail was not found. Reload the page." (404) and "The audit trail was refused (<code or status>)." (any other 4xx, no Try again).

## Phase D: messages (D21 part C)

**`src/components/admin/admin-copy.ts` (`ADMIN_COPY.messages`, staff-facing; nav item "Messages" for operations and admin, page `/admin/notifications`).** Wording the plan gives is used as given ("Dead notifications", "Messages", "Resend", and the R7 box sentence "I checked that the customer did not get this message."). The lines below are new and wait for your approval.
- [x] Page: "Customer messages that did not go out. Resend one only if the customer still needs it."; "Your role cannot open the messages."; the column names (Order, Status, Message, Channel, Problem, Sent to, Created, Action); "Refresh", "Load more", "N messages", "Loading the messages…", "The messages could not be loaded. Check your connection and try again.", "No failed messages." and "No messages were sent for this order."
- [x] Words for each message type, channel (SMS, Email) and status (Waiting, Sending, Sent, Not needed, Failed), and for each failure: Kept failing, Refused for good, No template, No phone or email to send to, Unknown whether it was sent, Too old to send, Test sender in use.
- [x] Resend: "Resending…", "Resent", "Cannot resend" (hint: "A message is not resent after 48 hours or after three resends."), "A copy was queued and will go out shortly."; and one sentence per refusal: no longer failed, too old, already resent, resent three times already, tick the box, not found, "We could not confirm the resend. Wait a minute and refresh before trying again.", "Too many staff actions in a short time. Wait a few minutes, then try again." (a 429; it was "Too many resends…", but the limit is the shared staff one, D24), and by status (D24 Minor 2, replacing "The message could not be resent. Try again."): "Your role cannot resend messages." (403), "Something went wrong on our side. Refresh the list before you try again." (5xx), "The message could not be resent. Check your connection and try again." (no answer), "The message could not be resent (<code>)." (any other refusal)
- [x] Audit table (part B2 follow-ups): "Too many requests. Wait a minute, then try again." (a 429) and "Enter the category's slug, such as hair-care, in lower case."

## Phase D: queues page (D19 part C)

**`src/components/admin/admin-copy.ts` (`ADMIN_COPY.queues`, staff-facing).** The section titles "Payment mismatches", "Payment checks blocked", "Refunds blocked", "COD to collect", "Returns" and the mismatch reasons "Paid against another order", "Different amount", "Partly refunded", "Second payment on this order" are the brief's; "Queues" is the prototype's nav label. These are mine:
- [x] Page: "Payments, refunds, returns and cash that need a person. Each action is checked by the server, then its queue reloads."; "Your role can see these queues but not act on them."; "This queue could not be loaded. Check your connection and try again."; "Nothing waiting."; "Only the oldest are shown here."; "Open the full list in Orders"; "Only the oldest 500 are shown. Close these to see the rest."; the columns "Payment id", "Paid / order total", "Waiting", "Action"
- [x] Section titles "COD return cash to hand back", "Orders on a lapsed prescription", "Failed messages", and the link "See failed messages" (to the failed-messages page, D21)
- [x] The text under each section, which carries the payment runbook's rules: mismatches ("Refund each one in full in the Razorpay dashboard, then close it here. Never refund the payment an order is using."), blocked checks ("Before Cancel unpaid: a payment of a different amount, or partly refunded, must first be refunded in full in the Razorpay dashboard."), blocked refunds ("If a refused refund was partly refunded by hand, refund the rest by hand, so it is refunded in full, before you retry. A payment already refunded is never retried: mark it refunded with its Razorpay refund id."), COD, returns, return cash, the lapsed prescription ("Next step: put the order on hold with the reason Prescription query, so the customer is asked for a new prescription.") and failed messages

## Catalogue: the owner's product list (C1, 2026-12-17)

The price rule no longer says the MRP is "printed on the pack": MRPs now come from the owner's list
too, and 19 products have no pack photo. Same sentence in all four places; see handoff row 32.

**`src/components/home/rails.tsx`, `src/components/catalogue/category-view.tsx`, `src/app/(store)/category/[slug]/page.tsx` (meta description)**
- [x] "Each price is the product’s MRP, less ₹20." (was "Each price is the MRP printed on the pack, less ₹20.")

**`src/app/(store)/legal/terms/page.tsx` (Prices; contractual: counsel to confirm, then bump `POLICY_VERSION`)**
- [x] "Each price is the product’s MRP, less ₹20." (was "The price of each pack is the MRP printed on it, less ₹20.")

## B1: bulk-order enquiry email (to the owner's inbox)

Pinned in `src/server/notifications/templates.ts` (`renderEnquiryEmail`); read by staff, not by
shoppers.
- [x] Subject: "New bulk-order enquiry" (with ": <product slug>" when the buyer came from a product page)
- [x] Lines: "Name: …", "Phone: +91 ….. …..", "Email: …", "Product: …" (when there is one), "Sent: <date, time> IST", "Ref: <enquiry id>" (the privacy erase finds the email by it), "Request:" then the buyer's text
- [x] A contact a privacy erase removed reads "removed at that person’s request"
- [x] Footer: "Sent by the bulk-order form on the Aarvion store." then "Aarvion Pharmaceuticals"

## B1: bulk-order page (`src/components/enquiry/enquiry-copy.ts`)

- [x] Title and line: "Bulk orders"; "For clinics, hospitals, pharmacies and other buyers who need larger quantities."
- [x] Intro: "Tell us what you need and how to reach you, and we will get back to you."
- [x] Labels: "Your name", "Mobile number" (hint "10 digits. +91 is optional."), "Email address", "What do you need?" (hint "The medicines, how many packs and how often. 10 to 2,000 characters.")
- [x] Errors: "Enter your name.", "Enter your full name, at least 2 letters.", "Enter your mobile number.", "Enter a 10-digit mobile number that starts with 6, 7, 8 or 9.", "Enter your email address.", "Enter an email address like name@example.com.", "Tell us what you need.", "Write at least 10 characters.", "Use <n> characters or fewer.", "Remove any characters that can’t be printed, such as invisible ones."
- [x] Button: "Send enquiry"; privacy notice: "We use your name, mobile number and email only to reply to this enquiry. See our privacy policy."
- [x] Sent: "Thank you. We have your enquiry."; "We will contact you on the mobile number or email address you gave."; link "Back to the shop"
- [x] Refusals: "You have sent several enquiries in a short time. Try again in about <n> minutes." (or "in a minute"), "We couldn’t accept these details. Check them and try again.", "We couldn’t send your enquiry. Check your connection and try again."
- [x] A field the server refused: "We couldn’t accept this name / mobile number / email address / request. Check it and try again."
- [x] Links: footer "Bulk orders"; product page "Buying in bulk?" (after the pack limit); the request starts "Product: <name>" from a product page

## Phase D: failed reads worded by what answered (D24 finish review, Minor 1)

`ADMIN_COPY.readFailure` (`src/components/admin/read-failure.ts`). It replaces the single "… could not be loaded. Check your connection and try again." of the staff admin gate, the dashboard, the Rx queue and review page, the orders list, the queues page and the messages lists, which blamed the connection for every failure. `<What>` is one of "The staff admin", "The prescriptions", "This prescription", "The orders", "The products", "The dashboard", "This queue", "The messages".
- [x] Nothing answered: "<What> could not be loaded. Check your connection and try again." (unchanged)
- [x] 429: "<What> could not be loaded: too many requests in a short time. Wait a minute and try again."
- [x] 5xx: "<What> could not be loaded: something went wrong on our side. Try again in a moment."
- [x] 403: "<What> could not be loaded: your account does not have access."
- [x] Any other refusal: "<What> could not be loaded (<code>)."

## B1: staff Enquiries page (`src/components/admin/admin-copy.ts`, `enquiries`)

Staff-facing; listed for completeness.
- [x] Nav "Enquiries"; title "Enquiries"; "Bulk-order enquiries from the store's form. Reply by phone or email, then mark each one handled."
- [x] Tabs "New", "Handled"; columns "Received", "Buyer", "Request", "Inbox email", "Action"
- [x] Email states "Waiting to send", "Sent", "Failed", "Not sent", with the hints "The inbox email failed. Reply from this list." and "No email went to the inbox (too many enquiries that hour, or no inbox set). Reply from this list."
- [x] "Mark handled", "Handled <when> by <name>", "Marked handled.", and the refusals (changed meanwhile, role, not found, too many, server, no answer)
- [x] Audit labels "Bulk enquiries viewed", "Bulk enquiry marked handled"

## D24 I2: cancels after packing (out of stock, returned to sender)

All NEW, on the controller's default rules (handoff row 41). The SMS texts need DLT registration
after approval ([runbook](../dev/runbooks/register-sms-templates.md)).

**SMS (`DLT_TEXT`, `src/server/notifications/templates.ts`)**
- [x] `out_of_stock`: "Aarvion: sorry, an item in order {#var#} is out of stock, so the order is cancelled. If you paid online, we will refund you in full. Details: {#var#}"
- [x] `returned_to_sender`: "Aarvion: the courier could not deliver order {#var#} and returned it to us, so the order is cancelled. If you paid online, we will refund you in full. Details: {#var#}"

**Email (subject, then the sentence; then "View order <number>" and the footer)**
- [x] `out_of_stock`: "Order <number> is cancelled"; "We are sorry: an item in your order is out of stock, so the order is cancelled. If you paid online, we will refund the full amount to the account you paid from. If you chose cash on delivery, there is nothing to pay."
- [x] `returned_to_sender`: "Order <number> is cancelled"; "The courier could not deliver your order and returned it to us, so the order is cancelled. If you paid online, we will refund the full amount to the account you paid from. If you chose cash on delivery, there is nothing to pay."

**Staff (`ADMIN_COPY`, `src/components/admin/admin-copy.ts`)**
- [x] Button "Returned to sender"; result "Order cancelled as returned to sender." (then the refund outcome); the reason in words "Returned to sender by the courier"; the Messages panel's types "Cancelled: out of stock" and "Cancelled: returned to sender"
- [x] Confirm steps: on a packed order "A packed order can only be cancelled as out of stock. The customer gets a message." with the button "Cancel and refund <₹X>" (paid online) or the usual "Cancel this order" (cash on delivery); on a shipped order "The courier brought this order back. Mark it returned to sender? The order is cancelled and the customer gets a message." with "Mark returned to sender — refunds <₹X>" or "Mark returned to sender — no cash to collect", and "Not yet"

**Customer order page (`ORDER_COPY.status`, `src/components/orders/order-copy.ts`), under "Cancelled"**
- [x] `outOfStock`: "An item ran out of stock before the order could ship."
- [x] `returnedToSender`: "The courier could not deliver the order and returned it to us."

## H16 finish review: privacy (`src/components/admin/admin-copy.ts`)

Staff-facing; listed for completeness.
- [x] Return refused because the customer was erased: "This customer's account has been deleted, so a return cannot be opened."

## H16 finish review: admin brand link (`src/components/admin/admin-copy.ts`, `homeLabel`)

Staff-facing; the accessible name of the rail's brand link now starts with its visible text (WCAG 2.5.3).
- [x] "Staff admin, Aarvion Pharmaceuticals dashboard" (was "Aarvion Pharmaceuticals admin, dashboard")

## Only the owner's photos (2026-12-19)

The site now shows only the owner's own Aarvion pack photos, so copy about Win2Age packs is gone.
- [x] Removed: the home FAQ item "Why do some packs say Win2Age Pharma?" and the footer link "Why some packs say Win2Age" (no product photo on the site shows a Win2Age pack).
- [x] Eye drops banner (`src/lib/catalogue/banners.ts`), NEW: the line "Hyloage, Hyloage-PG and Sysnet Ultra." (was "Hyloage, Sysnet Ultra, Caftop and Oloage-KT.") and the image's alt text "Hyloage and Hyloage-PG eye drop packs on a stone pedestal, Sysnet Ultra on a taller one behind".

## Fix PR A: sign-in, account, checkout and order pages (2026-12-19 vision pass)

Awaiting owner approval. Plain wording, no medical claims.
- [ ] Code step after a resend cooldown (`login-copy.ts`, `codeSentEarlier` + `codeSentEarlierTail`), NEW: "We sent a code to <number or email> a moment ago. Use that code, or ask for a new one when the timer ends." (replaces "We sent a 6-digit code to …" when no code went out this time).
- [ ] The /login page now also shows the existing toast "Signed in as <first name>" after a sign-in (same words as the header dialog's).
- [ ] Order page after an online payment that did not go through (`order-copy.ts`, `head.payFailed`), NEW: title "Your payment didn’t go through"; line "If money left your account, it will be applied to this order or refunded. To pay now, use Pay now: an order that is not paid within 60 minutes is cancelled." Shown only while the server has no payment recorded for the order; it never claims no money was taken (a late UPI capture is applied by the webhook or reconcile job, or refunded).
- [ ] Packed order (`actions.packedWhy`, `actions.help`), NEW: "This order is packed, so it can’t be cancelled now." with the link "Contact us for help" (to /contact).
- [ ] Delivered cash-on-delivery order with the cash recorded (`payment.paidCash`, `payment.paidCashNote`), NEW: tag "Paid in cash"; note "You paid ₹X in cash on delivery."
- [ ] `head.rx.sub`, changed: "A pharmacist is checking that your prescription covers each medicine." (was "They’re checking …", which had no subject).
- [ ] Product page: at a limit, the existing spoken sentence now also shows under the stepper ("An order can hold up to 20 packs." or "You can order up to 10 packs of <name>.").
- [ ] Cart pill while a signed-in cart loads: its accessible name is "Cart" (no count) until the cart is known.
- [ ] Add to cart pressed while a signed-in cart is still loading (`CART_SENTENCES.loading`), NEW, spoken: "Your cart is still loading."

## Storefront phone polish (final pass, PR B), awaiting owner approval

- [ ] Removed: the header search's "Strength 50 / 100 / 200" chip row (it showed Sacuwin's strengths whatever was searched). A strength is typed in the search instead ("sacuwin 100").
- [ ] Search: when nothing matches exactly, brands one typo away are offered under the NEW line: "No exact match for “<what was typed>”. Did you mean:" (`src/components/search/suggestion-list.tsx`; screen readers hear the same line, then the names). Enter alone never opens one of them: the shopper has to pick it, as it can be a different medicine.
- [ ] An unknown product link's tab title: "Page not found · Aarvion Pharmaceuticals" (was the home page's title).
- [ ] Product photos, link names for screen readers: "<photo alt text>, open full size".

## Final pass, fix PR C: staff admin and order labels (2026-12-19)

Staff-facing unless noted; all awaiting owner approval. Strings are in `src/components/admin/admin-copy.ts` unless a path is given.
- [ ] Payment chip of a delivered COD order whose cash is recorded (`orders.pay.codCollected`): "COD · Cash collected" (was "COD · Unpaid"; the word "Collected" alone was unused)
- [ ] Audit trail, record id typed with no record type (`audit.needType`): "Choose a record type to look this id up in, then press Filter." (was "Choose a record type first."); an order number needs no type
- [ ] Audit trail details (`audit.meta`): the labels "Amount", "Captured", "Expected", "Order total", "MRP", "Payment id", "Source", "Reason", "Resolution", "Channel", "Payment", "Packs", "Message", "Category", "MRP from", "Photos from", "Showing", "Decision", "Settlement", "File", "Pages", "Product", "Migration", "Failed checks", "Orders moved", "Orders unchanged", "Why", "Count", "Group", "Code", "Examined", "Deleted", "Kept", "Files", "Changed"; the words "yes" and "no" (a flag with no label of its own, e.g. "Late yes"); the sentences "<from> to <to>", "MRP <from> to <to>", "Changed <fields>", "By <who>", "From the command line", and the flags "New account", "Existing account", "Revoked", "Paid late", "With a cutout", "No cutout", "Delivery unknown, resent", "Registration number set", "Registration number cleared", "Opted in", "Opted out", "Now visible", "Now hidden"; field names "name", "composition", "form", "pack size", "MRP", "category", "visibility", "status"
- [ ] Orders search example (`orders.searchPlaceholder`, `orders.searchInvalid`, `audit.idInvalid.order`): "AAR-2612-00041" (was "AAR-2026-00041", a year, not the real AAR-YYMM-NNNNN)
- [ ] Order page hold (`orders.act.holdTitle`): the Put on hold button's tooltip "The reason recorded is: Prescription query" (replaces the line "Reason: Prescription query" under every order's Next steps)
- [ ] Order on hold (`orders.heldFor`): "On hold: <reason>." ; (`orders.holdEnds`): paid online "If this is not resolved, the order is cancelled and refunded on <date>." (as before), otherwise "If this is not resolved, the order is cancelled on <date>. Nothing was paid, so there is nothing to refund."
- [ ] Prescription decision form (`rx.noteHint`): "The customer sees this on their Prescriptions page in their account. It is not sent as a message." (was "Shown only on the customer's account page."); decided panel (`rx.review.note`): "Note shown to the customer" (was "Note sent")
- [ ] Prescription tables (`rx.cols.patient`, `dashboard.cols.patient`): the name column reads "Patient" (the name typed on the prescription), not "Customer"
- [ ] Products page (`products.searchLabel`, `searchPlaceholder`, `emptySearchHint`): "Search", "Name or slug", "Clear the search or a filter to see all <n>."
- [ ] Customer order page, refunded (`src/components/orders/order-copy.ts`, `head.cancelled.refunded`): "We refunded <₹X> to the account you paid from. It can take 5–7 working days to show there." (was "<₹X> was refunded to the account you paid from.")
- [ ] Put on hold question in the queues (`queues.ask.hold`): paid online as before ("...its refund waits while it is on hold, and if nothing is resolved in 7 days the order is cancelled and refunded."); otherwise "Put this order on hold and ask the customer for a new prescription? Nothing was paid, so if nothing is resolved in 7 days the order is cancelled and there is nothing to refund."

## D2: the sale unit, staff pages (2026-12-19), awaiting owner approval

- [ ] Order page items (`orders.cols2`): the column "To pack" (was "Qty"), e.g. "6 strips (60 tablets)" with "2 packs" under it, or "2 × 10 ml"
- [ ] Prescription review items (`rx.review.cols`): the column "In all" (was "Qty"), the same counts
- [ ] Order lists: a pack of several strips also says them, "Sacuwin 100 × 2 (6 strips)"
- [ ] Product editor and Add product (`products.errPackStrip`): "Use Strip of 10 tablets (or capsules), Bottle of 30 tablets (or capsules), 10 ml or 30 g."; the table's price cell for a product with such a label (`products.packFix`): "Fix the pack"

## Build D1: legal details, policies and the enquiry acknowledgement (2026-12-19)

Facts are the owner's (handoff rows 7, 23, 24, 36); the wording is new and awaits approval. Contractual: counsel may review.
- [ ] Footer (`store-footer.tsx`): no opening hours (removed by the owner, 2026-12-20); "Drug licence no. WLF21B2025DL000397"; "GSTIN 07AROPK1998E1ZD"; the address read "Aarvion Pharmaceuticals, New Delhi" (the full address is back since #557); the link "Complaints" (was "Grievances"). Registered pharmacist and grievance officer are gone
- [ ] Contact: sections "Customer care" (phone and email; no hours since 2026-12-20), "Who you are buying from" (name, city, licence, GSTIN) and "Complaints" (the street address went, and is back since #557)
- [ ] Complaints (`/legal/grievance`): "Call or email customer care."; what to include; "If a medicine arrived damaged, wrong or expired, tell us within 48 hours of delivery."; "Complaints about your personal data": "Raise these the same way."
- [ ] Privacy policy: who we are (licence, GSTIN), bulk-enquiry data, the named providers (MSG91, Resend, Vercel, MongoDB Atlas, Google, Razorpay), where data is stored, "We delete most personal data within 6 months (180 days)…" and one line per kind of data (`src/server/privacy/inventory.ts`)
- [ ] Terms, "Liability and governing law": what we are responsible for, what we are not, the limit of the order's amount where the law allows one, the rights nothing limits (death or injury, fraud, a defective medicine, the Consumer Protection Act, 2019), Indian law, the courts at Delhi, and the consumer commission
- [ ] Home, example shipping label: "Aarvion Pharmaceuticals, New Delhi" (was "…, Patparganj, New Delhi 110092")
- [ ] Acknowledgement email (`renderEnquiryAck`): subject "We have received your bulk-order enquiry"; "Hello <first name>," (or "Hello,"); "Thank you for your bulk-order enquiry. We will contact you on the mobile number or email address you gave."; "Customer care: <email>, <phone>."; "If you did not send this enquiry, you can ignore this email."; footer "Sent because this email address was entered in the bulk-order form on the Aarvion store."

## Build D1, review round: unused prescriptions and the terms (2026-12-19)

- [ ] Checkout, a prescription never checked within 180 days (`CHECKOUT_COPY.rx.staleWhy`): "You uploaded this 180 days ago or more and it was never checked. Upload a newer one."
- [ ] Privacy policy, prescriptions: "…180 days after you upload it, or a day later if we have not reviewed it. If it is approved and still valid then, it is kept until it expires."
- [ ] Terms, Prescriptions: removed the promise that a replacement prescription can be used on an order already placed
## Build D4: the admin role and the hold message (2026-12-19)

All awaiting owner approval. Staff strings are in `src/components/admin/admin-copy.ts` (`rx.review`).
- [ ] SMS `rx_rejected`, reworded: "Aarvion: we could not approve the prescription for order {#var#}, so the order is cancelled. If you paid online, we will refund you in full. Details: {#var#}"
- [ ] Email `rx_rejected`, reworded: "Order <number> is cancelled"; "We could not approve the prescription for your order, so the order is cancelled. If you paid online, we will refund the full amount to the account you paid from. If you chose cash on delivery, there is nothing to pay."; "The order page says why. You can order again with a new prescription."
- [ ] `on_hold` (SMS and email), NEW type with the words `rx_rejected` had: "Aarvion: order {#var#} is on hold and needs your attention. See what to do next: {#var#}"; staff label "On hold" (`messages.types`)
- [ ] Staff, a pharmacist account with no number: "A pharmacist account needs a registration number before it can decide prescriptions. Ask an admin to add it." (was "Only a registered pharmacist can decide prescriptions.")
- [ ] Staff, decided already: "Someone else has already decided this prescription." (was "Another pharmacist …"); the record's label "Decided by" (was "Pharmacist") with "<name> (<role>)" and ", reg. <number>" only when there is one

## Build D4: a rejected prescription cancels the order (2026-12-19)

All awaiting owner approval.
- [ ] Refunds and cancellation page: "If we cannot approve your prescription, the order is cancelled. If you paid online, the full amount is refunded to the original payment method in 5–7 working days. A cash on delivery order owes nothing. You can order again with a new prescription." (was "… the order is put on hold …")
- [ ] Terms: "If we cannot approve the prescription, the order is cancelled and your payment is refunded in full." and, without online payment, "If we cannot approve the prescription, the order is cancelled."
- [ ] Staff report after a decision (`rx.review.report`): "Cancelled <order>. Refund requested." (or the other refund words), "Cancelled <order>. No payment to refund."; not cancelled: "the gateway could not say whether it was paid. If a payment arrives, the order is cancelled and refunded. Check it under Queues."
- [ ] Staff labels: reason "Prescription rejected"; message "Cancelled: prescription rejected"

## Build D4: the pages for a rejected prescription (2026-12-19)

All awaiting owner approval.
- [ ] Order page (`order-copy.ts`): under "Order cancelled", "We couldn’t approve the prescription for this order." before the money sentence; the note "We couldn’t approve your prescription, so this order is cancelled. <the reason> To order again, upload a new prescription, then use Re-order on this page." with the button "Upload a new prescription"
- [ ] Order timeline: "Prescription not approved" with the reason; "We couldn’t approve the prescription, so the order was cancelled."
- [ ] Wording that named a pharmacist as the decider now says "we": on hold "We couldn’t approve it, so nothing has been packed."; "Upload a newer one and we will check it again."; the reason `other` "We couldn’t approve this prescription."; checkout "We couldn’t accept this prescription."
- [ ] Staff confirmation (`rx.review.ask`): "Reject this prescription?" / "Revoke this approval?"; "<order> is cancelled and <₹X> is refunded to the customer."; "<order> is cancelled. It is not paid yet; a payment that arrives later is refunded."; "<order> is cancelled. It is cash on delivery, so nothing has been paid."; "<order> is already confirmed, so it goes on hold. If nothing is resolved in 7 days it is cancelled and refunded."; "<order> is not changed (<status>)."; "The customer gets one message for each order. This cannot be undone."; "No open order is linked to it."; buttons "Yes, reject", "Yes, revoke", "Not now"; under the form "Next you see what happens to each linked order."

## Build D4, review round 1 (2026-12-19)

All awaiting owner approval.
- [ ] Prescription policy: "Rejected. The order is cancelled, and refunded in full if you paid online. We tell you by SMS or email; the order page says why."
- [ ] Prescription policy, how long it is valid: "You cannot change the prescription on an order you have placed: to use a new one, order again." (was "That includes a replacement prescription that the pharmacist approves."; no such step exists)
- [ ] Home FAQ and ordering steps: "... we cancel the order and refund your payment. We tell you by SMS or email; the order page says why." and, without online payment, "... we cancel the order. We tell you by SMS or email; the order page says why."
- [ ] Order page, unpaid order on a rejected prescription: "Prescription not approved"; "We couldn’t approve the prescription for this order, so it can’t be paid for. We’ll cancel it once we’ve checked its payment."
- [ ] Staff report: "Cancelled <order>. Not paid yet; a late payment is refunded."; "the gateway could not say whether it was paid. A payment already under way is refunded. It is cancelled automatically once the gateway answers."; "a payment was found that does not match the order, and it is not refunded automatically. Settle it under Queues, Payment mismatches. If the order is also listed there as unpaid, then use Cancel unpaid."

## Held orders: what really settles a hold (2026-12-19)

All awaiting owner approval. Nothing attaches a new prescription to a placed order, so no text asks for an upload on one.
- [ ] Order page on hold (`order-copy.ts`): "Your order is on hold"; "We have a question about your prescription. Nothing has been sent." (was "We need a new prescription"; "Nothing has been packed. Upload a valid prescription to continue.")
- [ ] Its note: "We have a question about your prescription. <the reason, if it was rejected> Contact customer care with your order number. If it is not settled by <date, time>, the order is cancelled." or, paid online, "... the order is cancelled and your payment is refunded in full."; "You can also order again with a new prescription."; button "Contact customer care" (was "Upload a new prescription")
- [ ] Timeline: "On hold: a question about your prescription"; "Contact customer care to settle it." (was "On hold: prescription not approved"; "Upload a newer one and we will check it again.")
- [ ] A paid order on hold is tagged "Paid online" (was "Refund in progress": the refund starts only if the order is cancelled)
- [ ] Staff: "The customer is asked to contact customer care." in the put-on-hold question, its answer and the lapsed-prescription hint (was "asked for a new prescription")
- [ ] Order page, unpaid online order on a rejected prescription: status tag "Prescription not approved", payment tag "Payment not confirmed", and one timeline step, "Checking its payment" / "This order can’t be paid for." (was "Awaiting payment", "Waiting for payment", "<amount> to pay online")
- Unchanged: the `on_hold` SMS and email. They say to see the order page or contact us, which is still right.

- [ ] Staff report: "Cancelled <order>. Not paid yet; a late payment is refunded."; "the gateway could not say whether it was paid. The customer can no longer pay for it. It is cancelled automatically within about an hour; if it is listed under Queues, cancel it there."; "a payment was found that does not match the order, and it is not refunded automatically. Settle it under Queues, Payment mismatches."

## D2: 30% off MRP and packs of at least 30 (2026-12-19), awaiting owner approval

- [ ] Home note, category band, category search description, cart subtitle and empty cart: "Each price is 30% off the product’s MRP." (was "… less ₹20.")
- [ ] Terms, Prices (contractual): that sentence, then "It is rounded down to a whole rupee, so it is never more than 70% of the MRP.", and the NEW paragraph "Tablets and capsules that come in strips are sold in packs of at least 30: for example, a strip of 10 is sold as a pack of 3 strips, and a strip of 15 as a pack of 2. The product page shows what one pack holds, with the MRP and the price of the whole pack. Bottles are sold singly." `POLICY_VERSION` is 2026-12-20.
- [ ] What a pack holds, everywhere it is named: "Pack of 3 strips (30 tablets)"; the tag "30% off"; the receipt caption "30% off MRP" (was "₹20 × 3 packs")
- [ ] Product details: "Net quantity: Pack of 3 strips (42 tablets). Strip of 14 tablets each"; "MRP: ₹1,221 for the pack, ₹407 a strip, inclusive of all taxes"
- [ ] Staff products page: the sentence under the title, "MRP (one strip or bottle)", "Selling price (one pack)"; editor: "MRP (₹ per strip or bottle)", "(30% off MRP)", "Never stored. Always 30% off the MRP of the pack, rounded down to a whole rupee.", "One strip or bottle, e.g. Strip of 10 tablets. Strips are sold in packs of at least 30.", "MRP must be ₹21 or more."; the MRP question's rows "MRP ₹650. Pack of 3 strips (30 tablets) at ₹1,365"
- [ ] Editor, a label that changes the strips: "Change the pack from Strip of 10 tablets to Strip of 15 tablets?" with "Change the pack"; the server's refusal "That changes the MRP by more than 25%, or what a pack holds. Confirm it, then save again."; audit trail "Pack <old> to <new>"
- [ ] Checkout, a price or pack that changed while ordering: "A price or a pack was updated, so nothing has been ordered yet. The total is ₹X. Check it and place the order again." (was "The total changed to ₹X because a price was updated. …"), then each changed line, "Bemptor-R40: Pack of 2 strips (30 tablets), ₹910 a pack."

## D3: 10% off orders paid online (2026-12-20), awaiting owner approval

Shown only where online payment is on.
- [ ] Checkout, payment step: "10% off, you pay ₹1,537" under "Pay online", "You pay ₹1,708" under "Cash on delivery"
- [ ] Checkout summary, order page and staff order page: the line "Online payment discount"
- [ ] Terms, Prices (contractual), only once online payments are live: "If you pay online, you get a further 10% off the total of the order, and what you pay is rounded down to a whole rupee. This does not apply to cash on delivery."; always: "A refund of an order is the amount you paid for it."
- [ ] Checkout, a price that changed while paying online, after the changed lines: "These pack prices are before the 10% off for paying online. The total includes it."
- [ ] Footer: the line "About Aarvion, To be added" is removed

## Checkout waits for the cart (2026-12-19), awaiting owner approval

- [ ] On the Checkout link, also spoken, while the last cart changes are being saved: "Updating cart…"
- If a change failed it shows a sentence already in use: "We couldn’t update your cart. Check your connection and try again."

## Final check fixes (2026-12-19), awaiting owner approval

- [ ] Order page, the total once nothing is left to pay: "Amount paid" (money was taken) or "Order total" (was "Total payable")
- [ ] Order page, an approved return, after "Delivered on <date>.": "Your return is approved." then "A refund of ₹X to the account you paid from is due.", "We refunded ₹X to the account you paid from.", "We will hand back the ₹X you paid in cash.", "We will hand back any cash you paid on delivery." (cash not recorded) or "Your cash has been handed back."
- [ ] Order page, an approval withdrawn later: "Approved for this order" with "We approved this prescription for this order and later withdrew the approval. This order is not affected, but the prescription can’t be used for new orders." (returned to sender: "... The prescription can’t be used for new orders."). An order the withdrawal held and that was then cancelled reads "Rejected" with the reason
- [ ] Staff, reject question: "<order> is already packed, so it goes on hold. …"; "The customer gets a message for each order that is cancelled or put on hold, and another when a refund is done. A payment that arrives later is refunded, with a message too. Nothing is sent for an order that is not changed. This cannot be undone." (only the parts that apply); "The customer gets no message. This cannot be undone." (was "The customer gets one message for each order. …")
- [ ] Staff, reason "Other": label "Note to the customer"; "Explain the reason in the note."
- [ ] Staff, approved cash return: "The cash is not recorded as handed back yet. When the customer has it, mark it under Queues, COD return cash to hand back."; when its cash was never recorded as collected, "This order’s cash is not recorded as collected. If the customer paid, hand it back, then mark it under Queues, COD return cash to hand back."; "The cash has been handed back to the customer."
- [ ] Shipping policy: "When it ships, we send you the courier’s name and tracking number by SMS or email."; "We do not promise a delivery time. Once you have the courier’s name and tracking number, you can ask the courier where your parcel is. Your order page shows the order’s status."
- [ ] Complaints: a section "Who you are buying from" with the licence number and GSTIN, as on Contact
- [ ] Account deletion: "Some records, such as order records, may have to be kept …" (was "invoices")
- [ ] Qraft’s pack reads "200 ml bottle" (was "200 ml"), like the eye drops
- [ ] Home FAQ, a rejected prescription, with online payment on: "... we cancel the order and refund your payment if you paid online. ..." (was "You pay when you place the order. ... and refund your payment.", untrue for cash on delivery)

## Owner's notes on the home page (2026-12-19, #557)

Asked for by the owner; the exact words are new.

- [ ] Small category tiles name two brands: "Vildage-M, Glyciwin-M1 and more", "Mucohelp, Erdogem and more", "Dexmore-60, Qraft", "Imecal-XT, Qcerin-50 and more", "Silonice 8, Silonice D8"

## Bulk orders in the header (2026-12-21), awaiting owner approval

Asked for by the owner ("move the bulk order form to top along with upload prescription button").

- [ ] Store header, beside "Upload prescription": a quieter link "Bulk orders" (the footer's own label) to `/bulk-orders`. Its words drop to an icon at 1199px and below and the link is left off at 959px and below, like Upload prescription on phones

## SMS wording the DLT rules need (2026-12-19), proposed, awaiting owner approval

Not in the code yet: the code changes only after you approve, in the same PR that updates
[the runbook](../dev/runbooks/register-sms-templates.md). Telecom rules allow two variables in a
text (a third only with reasons on record), and the `shipped` SMS has four (order number, courier,
AWB, link), so the DLT portal is likely to refuse it as written. Every other text has two.

- [ ] SMS `shipped`, replacing "Aarvion: order {#var#} has shipped with {#var#}, AWB {#var#}. Details: {#var#}": "Aarvion: order {#var#} has shipped. Courier and AWB are on your order page: {#var#}". The courier and AWB stay in the email and on the order page. (This also changes the shipping policy line "we send you the courier’s name and tracking number by SMS or email", which stays true through the email; a customer with a phone number only reads them on the order page.)

## SMS turned off: email sign-in only (2026-12-19), awaiting owner approval

Shown only while `SMS_PROVIDER=none`; the approved wording returns when SMS is turned on.

- [ ] Sign-in: "We use your email to sign you in and to send updates about your orders."; "We couldn’t send the code. Please try again in a few minutes."; sign-up news box "Optional. By email. Change it any time in your account."; sign-in page list "Sign in with a one-time code by email. No password to remember."
- [ ] Account: "You sign in with your email. It changes only after we verify it with a code."; "Tell me about new Aarvion medicines by email"
- [ ] Home questions and ordering steps, prescription policy: "We tell you by email; the order page says why." (was "by SMS or email")
- [ ] Terms: "a one-time code that we send by email". Shipping: "the courier’s name and tracking number by email".
- [ ] Privacy policy: "The email address you sign in with, and your name."; "To send you order updates by email."; "Resend, which delivers our email." (MSG91 is not named); "Our email messages never include …"; "… enquiry replies we send you by email are deleted after 90 days."
- [ ] Staff: "Use the email on your staff account."; ship form "The customer gets the courier, AWB and this link by email."; "SMS is turned off, so this message cannot be resent."
- [ ] Account, an account with no email yet: "Add your email to sign in next time. We save it after we verify it with a code."
- [ ] Sign-in, a page opened before SMS was turned off: "We can’t send codes by SMS right now. Please sign in with your email."
- [ ] Staff messages, an SMS row: "Cannot resend (SMS is off)", with the hint "SMS is turned off, so an SMS is not resent."


## Sign in with Google, privacy policy (2026-12-20), awaiting owner approval

Shown only while Google sign-in is offered (both Google values set); without it the policy does not
name Google sign-in.

- [ ] What we collect: "If you sign in with Google: the name, email address and account id Google gives us, and whether Google has confirmed the email. We get no Google password, and we keep no Google photo or token."
- [ ] Who we share it with: "Google, if you sign in with Google: it tells us who you are."
- [ ] How long we keep it, added to the account line: "If you connect Google, the account also holds your Google account id until you disconnect it."
- [ ] How long we keep it, new line: "If you start signing in with Google and have not finished, the name, email address and account id Google gave us are deleted shortly after 10 minutes."

## Sign in with Google, staff audit labels (2026-12-20), awaiting owner approval

The staff audit page names these two actions. They now cover Google as well as a phone or email.
The customer wording for Google sign-in comes with the pages PR.

- [ ] `account.channel_add`: "Sign-in method added" (was "Phone or email added")
- [ ] `account.channel_change`: "Sign-in method changed" (was "Phone or email changed")

## Sign in with Google, the pages (2026-12-20), awaiting owner approval

Shown only while Google sign-in is offered. "Continue with Google" is Google's own wording.

- [ ] Sign-in: "Continue with Google", then "or" above the email form.
- [ ] Sign-up after Google: "<email> is confirmed by Google. One more step and you’re in."
- [ ] An address Google does not run: "First confirm this email with a code. Then your Google account is connected, and you can use it next time."
- [ ] How Google ended, one sentence each: "You cancelled signing in with Google."; "Signing in with Google took too long. Please try again."; "Signing in with Google didn’t work. Please try again, or use an email code."; "Too many sign-in attempts from this network. Please try again later."; "Staff accounts sign in with an email code, not Google."; "This account can’t be signed in to. Please contact customer care."; "This account is connected to a different Google account. Sign in with an email code instead."; "Google hasn’t confirmed this email address yet. Sign in with an email code instead."
- [ ] Account: "Google"; "Connected"; "Not connected. Choose “Continue with Google” when you sign in to connect it."; "Disconnect"; "Disconnecting…"; "Google disconnected." followed by the line for the account's email; "Add an email first, so you can still sign in without Google."
- [ ] Account, shown under "Connected" and after a disconnect. For a Gmail or googlemail address: "While your account email is this Gmail address, signing in with that Google account connects it again. To stop that, change your email." For any other address: "If your organisation runs this email address on Google Workspace, signing in with that Google account connects it again; otherwise it needs an email code first. To stop that, change your email."
- [ ] Sign-in, a code that signed in but did not connect Google: "You’re signed in with your email code. Google wasn’t connected to this account."
- [ ] Terms: "You can also sign in with your Google account. Google tells us your name and email address; your Google password stays with Google. You can disconnect Google from your account page."
- [ ] Email sent on every new Google link (server, #567): subject "Google sign-in was connected to your Aarvion account"; "Google sign-in was connected to your Aarvion account, so that Google account can now sign you in." and "If this was not you: sign in with a code sent to this email, open Account, choose Disconnect next to Google, then contact our customer care."
