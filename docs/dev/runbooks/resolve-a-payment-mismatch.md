# Runbook: resolve a payment mismatch

A **mismatch** is a payment the gateway captured that no order could take: a second payment on an
order that is already paid (the customer paid twice, or from two tabs), a payment of another
amount than the order's, one already partly refunded, or one for another gateway order. The app
never keeps that money silently and never refunds it by itself: it records one
`payment.mismatch` audit row per order and payment (`reason` `state`, `amount`, `refunded` or
`order`) and leaves it for staff. This is the work: refund the customer by hand, then close the row.

Who: operations and admin see the queue (capability `queues.act`). Pharmacists do not.

**Planned for Vercel.** Nothing is deployed yet and no live gateway is connected. The queue and
both resolutions run in `tests/int/admin-queues.test.ts` against the fake gateway; the Razorpay
dashboard steps below are **not verified here**.

## Find the open mismatches

- Admin page: the dashboard's "Payment mismatches" count links to `/admin/queues#mismatches`,
  where each row has "I refunded it in Razorpay" and, for an admin, "No refund needed" (both ask
  first); the API is `GET /api/admin/queues/mismatches`.
- Each row names the order number, the gateway payment id (`pay_…`), the `reason`, the `source`
  that saw it (`checkout`, `webhook`, `reconcile`, `staff` (a staff "check again"), `customer_cancel` or
  `placement` (the gateway check before a customer's cancel or a supersede)), the amount the gateway captured and
  the amount the order expected, both in paise. A payment is listed once however many times it was
  reported.

## Refund it in the Razorpay dashboard

1. Open the payment by its id in the Razorpay dashboard (Transactions, Payments, search `pay_…`)
   and check that the payment is **captured** and that the order it names is the one the row names.
2. Look at the order in the admin first. A `state` mismatch on a paid order is normally the second
   payment of a customer who paid twice: refund the **second** payment, not the one the order holds
   (the order's own payment id is on the order). Never refund the payment the order is using.
3. Choose **Refund**, the **full** amount (a partial refund does not close the row), and a normal
   speed. Razorpay shows the refund as processed or pending.
4. Wait until the payment shows as fully refunded in the dashboard before the next step.

## Close the row

- **Refunded in the dashboard** (operations or admin): `POST /api/admin/queues/mismatches/resolve`
  `{ orderId, paymentId, resolution: "refunded_in_dashboard" }`. The server asks the gateway
  itself, and only a payment refunded for its whole amount closes the row: otherwise
  `not_refunded_at_gateway` (409) and nothing is written. `gateway_unavailable` (503) means the
  gateway could not be asked: retry in a minute.
- **No refund needed** (admin only): the same call with `resolution: "no_refund_needed"` and a
  required `why`: `duplicate_report` (the same payment seen twice under another id), `test_payment`
  (a test-mode payment) or `other`. This closes the row without checking the gateway, so use it
  only when no money is owed. An operations user gets `forbidden`; no `why` is `why_required`.
- Closing writes one `payment.mismatch_resolved` audit row (who, the resolution, the reason). A
  second attempt at the same payment is `already_resolved`. The row leaves the queue and the
  dashboard count at once.

## An unpaid order the cron stopped checking

After six failed gateway checks in a row the cron stops asking about a prepaid order that is still
`pending_payment` and flags it `checkBlocked` (one `payment.check_blocked` audit row). It shows in
the dashboard's "Check blocked" count and `GET /api/admin/orders?queue=check_blocked`. On the
order's admin page, operations and admin get the buttons "Check again" and "Cancel unpaid" (it asks
first). The order's plain "Cancel" is not offered on such an order and the server refuses it
(`use_cancel_unpaid`, 409): it would not ask the gateway. The customer's own cancel and the
supersede of an earlier unpaid order (the customer places the same cart again) ask the gateway
first, as Cancel unpaid does: a payment that pays the order places it (not cancelled; at checkout
the shopper is told their earlier order went through, with a link to it). A captured payment the
order cannot take (another amount, partly refunded) becomes a mismatch row here (source
`customer_cancel` or `placement`) and the order stays unpaid and blocked; if the gateway cannot
answer, nothing is cancelled. In both cases the customer's cancel answers 409
`payment_check_unavailable` ("We're checking your payment…") and the supersede leaves the older order
in place, so **two unpaid orders of one cart can coexist**: the older one stays in "Payment checks
blocked" (the cron no longer checks it) until you settle it, or the webhook reports a payment. Underneath, staff act with `POST /api/admin/orders/<number>/payment-check` `{ action, expectedRev }` (`expectedRev` is the
order's `rev` as the screen showed it; a different one is `stale`):

- **recheck** ("Check again"): the server lists the gateway order's payments and applies every
  captured one exactly as the checkout, webhook and cron do (source `staff`; the `payment.paid`
  row names you). The payment that pays the order places it (unblocked in the same write); any
  other captured payment is recorded as a mismatch row, so a customer who paid twice shows up in
  the mismatch queue above. A captured payment of another amount, or partly refunded, is `mismatch`:
  the order stays blocked. With no captured payment the block is released (`payment.check_resolved`,
  `released`) and the cron checks the order again. `gateway_unavailable` (503) writes nothing: retry
  later.
- **cancel_unpaid**: the server asks the gateway first. A captured payment is refused
  (`payment_captured`, 409): use "Check again", which applies it. If that answers `mismatch` (the
  captured payment is of another amount, or partly refunded, so the order cannot take it), the
  order stays blocked and cancelling is refused until that payment is **fully refunded in the
  Razorpay dashboard** (see "Refund it" above; once the gateway shows it refunded, it is no longer
  captured); then "Cancel unpaid" works. An unreachable gateway is
  `gateway_unavailable` (503) and nothing is cancelled: retry. Only with no captured payment is the
  order cancelled with the reason `payment_not_completed` (and a `payment.check_resolved` row,
  `cancelled`). Residual risk: a payment the customer completes after that check lands on a
  cancelled order; the webhook, the checkout callback or the cron's 24-hour sweep of unpaid
  cancels records it and refunds it, so it is refunded, not lost. If the gateway is down for more
  than a day, look at the order in the Razorpay dashboard before you cancel.

## A refund the system blocked

When a refund of a cancelled order fails for good, the order keeps `payment.status: refund_pending`
and `payment.refund.blocked` says why (a `refund.blocked` audit row too; nothing retries it). It
shows in the dashboard's "Refunds blocked" count and `GET /api/admin/orders?queue=refund_blocked`.
On the order's admin page the buttons are "Retry refund" (only for `rejected` and
`payments_disabled`) and "Mark refunded" with the refund id. Underneath, staff act with `POST /api/admin/orders/<number>/refund` `{ action, refundId?, expectedRev }`:

- `rejected` or `payments_disabled`: look at why in the gateway dashboard (a switched-off account,
  a refused request), fix it, then **retry**. The block is lifted and the refund goes through the
  same code as the first try (`refund.retry` audit row); the answer carries the outcome
  (`processed`, `requested`, or `blocked` again). It cannot refund twice: `executeRefund` takes the
  order's refund lease, looks the payment up afresh and the gateway refuses a refund past the
  captured amount. If you refunded the payment by hand in the dashboard while it was blocked, a
  retry makes the gateway refuse, the order becomes `already_refunded`, and then you mark it as
  below.
- `already_refunded` or `amount_mismatch`: **never retry** (`not_retryable`). Check the payment in
  the gateway dashboard. If it was refunded (by hand, or by the app before a crash) in full for
  what the gateway captured, send **mark_refunded** with the refund id the dashboard shows
  (`rfnd_…`). The server asks the gateway itself: the payment must show its whole captured amount
  refunded (`not_refunded_at_gateway` otherwise), and the id must be a refund of this payment that
  is `processed` (`refund_not_found` for a typo or another payment's refund, `refund_not_processed`
  while it is still pending: wait and retry). Then the order becomes `refunded`, a
  `refund.resolved` audit row records the block, the amount the gateway reports refunded and the
  order total, and the customer gets the `refunded` message. If it was **not** refunded, refund it
  by hand in the dashboard first, in full, and then mark it. Nothing is written until every check
  passes.
- A `rejected` block where you refunded **part** of the payment by hand: a retry sends the full
  total, the gateway refuses it and the block stays `rejected` (not `already_refunded`), and
  **mark_refunded** is refused (`not_markable`). Refund the rest by hand in the dashboard so the
  payment is refunded in full, **before** you retry; the retry then ends `already_refunded` and you
  mark it as above.

## Reading the audit trail

The admin Staff page (admin only) shows the audit trail. One thing to know when reading it: a
payment a staff member captured by hand writes its `order.status` row with actor `system` and its
`payment.paid` row with the staff member, at the same instant. The page shows the staff member's
name on that `order.status` row too ("recorded with the payment"). The `payment.mismatch` rows a
staff recheck writes still show System, with `source staff` in their details: the person is
not recorded on those.

## Retention

The mismatch queue is built from audit rows, which the planned 8-year audit retention (H10) deletes.
A mismatch left open that long would leave the queue, so do not leave one open.

## Never

- Never refund the payment an order is using, and never refund by hand a payment the app already
  refunded (the order's `payment.refund`): it would refund twice.
- Never put a payment id, amount or customer detail in a chat, ticket or commit message.

## After the change

Nothing in the repo changes for a resolution; it is data. If you change the queue code, run
`pnpm exec vitest run --project int tests/int/admin-queues.test.ts
tests/int/payment-capture.test.ts tests/int/reconcile.test.ts` and add a `CHANGELOG.md` line.
