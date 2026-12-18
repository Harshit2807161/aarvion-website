# Runbook: an order found out of stock after packing, or returned by the courier

Two cases that start after the order is packed (D24 I2). The rules are the controller's defaults
and await the owner (handoff row 41). Operations and admin (`orders.act`) do both from the order's
admin page, `/admin/orders/<number>`. Never mark such an order delivered, and never put it on hold
for this: a hold tells the customer their prescription is the problem.

## A packed order turns out to be out of stock

1. Open the order. It shows "Cancel order" next to "Ship order" and "Put on hold".
2. Choose **Cancel order**. A packed order can only be cancelled as out of stock, so there is no
   reason list; add a note if it helps the next person (only staff see it: the customer's order page and
   order JSON carry the reason, never the note; it is never logged).
3. The button says what happens to the money: **Cancel and refund ₹X** for an order paid online,
   **Cancel this order** for cash on delivery (nothing was collected).
4. The answer says the refund outcome ("Refunded.", "Refund requested.", or that it will be retried
   or is blocked). A blocked refund is in the Queues page, as for any cancel.

The customer gets the "out of stock" message (SMS and email) and, once the money moves, the
"refunded" one. Their order page says "An item ran out of stock before the order could ship."

## A shipped order comes back from the courier (RTO)

Do this when the courier reports the parcel returned to sender (refused, unreachable, wrong
address) and it is back with us, not while it is still out for delivery.

1. Open the order. A shipped order shows **Mark delivered** and **Returned to sender**.
2. Choose **Returned to sender**. It asks first; the button names the outcome:
   **Mark returned to sender — refunds ₹X** for an order paid online (the full amount, through
   Razorpay, like any cancel), or **Mark returned to sender — no cash to collect** for cash on
   delivery. "Not yet" closes it without a change.
3. The order is cancelled with reason `rto`. A COD order joins no cash queue: there is nothing to
   collect and nothing to hand back. The shipment (courier and AWB) stays on the order.

The customer gets the "returned to sender" message and, for a prepaid order, the "refunded" one.
Their order page says "The courier could not deliver the order and returned it to us."

## If it is refused

- "This order changed while you were looking at it": someone else acted first; read the order
  again and decide from what it shows now. Pressing twice never refunds twice: the second press is
  refused, and the refund itself is idempotent.
- "This order cannot take that step now": the order is no longer packed or shipped (already
  cancelled, delivered or on hold). Nothing was written.
- The SMS of these two messages is skipped until their DLT templates are registered
  ([register the SMS templates](register-sms-templates.md)); the email still goes.
