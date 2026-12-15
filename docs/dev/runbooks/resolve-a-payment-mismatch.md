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

- Admin page: the dashboard's "Payment mismatches" count and its queue (the admin screens are a
  later task); the API is `GET /api/admin/queues/mismatches`.
- Each row names the order number, the gateway payment id (`pay_…`), the `reason`, the `source`
  that saw it (`checkout`, `webhook`, `reconcile` or `staff`), the amount the gateway captured and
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

## Never

- Never refund the payment an order is using, and never refund by hand a payment the app already
  refunded (the order's `payment.refund`): it would refund twice.
- Never put a payment id, amount or customer detail in a chat, ticket or commit message.

## After the change

Nothing in the repo changes for a resolution; it is data. If you change the queue code, run
`pnpm exec vitest run --project int tests/int/admin-queues.test.ts
tests/int/payment-capture.test.ts tests/int/reconcile.test.ts` and add a `CHANGELOG.md` line.
