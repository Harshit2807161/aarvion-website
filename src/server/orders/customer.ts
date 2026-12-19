import type { ObjectId } from "mongodb";
import { z } from "zod";
import { plainText } from "../account/addresses.ts";
import type { UserDoc } from "../auth/users.ts";
import { mergeGuestCart, type CartView } from "../cart/service.ts";
import { getPurchasableBySlugs } from "../catalogue/queries.ts";
import { applyTransition, findOrderForUser, type OrderDoc } from "./orders.ts";
import { checkBeforeCancel } from "./payment.ts";
import { executeRefund } from "./refunds.ts";
import { CANCEL_NOTE_MAX, CANCEL_REASONS, reorderQty } from "./rules.ts";
import { RX_REJECTED_CANCEL_REASON } from "./status.ts";
import { log } from "../log.ts";

/**
 * What a signed-in customer does to their own orders (O11). Every lookup carries the owner in its
 * filter, so another user's order is `not_found`, the same answer as a missing one. A cancel
 * note is stored and returned to its owner and never logged; logs here hold ids and error names.
 */
export const CancelBody = z.strictObject({
  reason: z.enum(CANCEL_REASONS),
  note: plainText(0, CANCEL_NOTE_MAX).optional(),
});
export type CancelBody = z.infer<typeof CancelBody>;

export type CancelResult =
  | { ok: true; order: OrderDoc }
  | {
      ok: false;
      error:
        | "not_found"
        | "not_cancellable"
        | "conflict"
        | "payment_received"
        | "payment_check_unavailable";
    };

/** How often a cancel re-reads and decides again after losing a race with another write. */
const CANCEL_ATTEMPTS = 3;

/**
 * Cancels the user's order through the cancel edges (nothing after packing: `transition()` refuses
 * any other, which is `not_cancellable`; a cancel the customer already made is answered again as
 * ok, so a retry after a lost response is idempotent). A paid order's refund is
 * executed after the commit: `blocked` is final, and `busy`, `refund_unconfirmed` and `failed`
 * are left to the cron, so the cancel still succeeds. Losing a race re-reads and decides again.
 * An unpaid order whose payment checks are blocked is asked about at the gateway first
 * (`checkBeforeCancel`): a captured payment is applied instead (`payment_received`: the order is
 * placed and paid, and can still be cancelled for a refund); a gateway that cannot answer, or a
 * captured payment the order cannot take (a mismatch, now with staff), is
 * `payment_check_unavailable` (the order is not cancelled blind).
 */
export async function cancelOrderByCustomer(i: {
  user: UserDoc;
  number: string;
  body: CancelBody;
  now: Date;
}): Promise<CancelResult> {
  const { user, body, now } = i;
  for (let attempt = 0; attempt < CANCEL_ATTEMPTS; attempt++) {
    const order = await findOrderForUser(i.number, user._id);
    if (!order) return { ok: false, error: "not_found" };
    // A retry of a cancel that already committed (a lost response) is the same answer, not a 409.
    // Nor is losing a race with a rejected prescription, which cancels (and refunds) it too.
    if (
      order.status === "cancelled" &&
      (order.cancel?.by === "customer" || order.cancel?.reason === RX_REJECTED_CANCEL_REASON)
    ) {
      return { ok: true, order };
    }
    const check = await checkBeforeCancel(order, now, "customer_cancel");
    // A mismatch (another amount, partly refunded) is with staff now: the order is not placed.
    if (check === "unavailable" || check === "mismatch") {
      return { ok: false, error: "payment_check_unavailable" };
    }
    if (check === "paid") return { ok: false, error: "payment_received" };
    if (check === "cancelled") continue; // read it again: the branch above answers it
    const res = await applyTransition({
      order,
      event: { type: "cancel", reason: body.reason, note: body.note || undefined },
      by: "customer",
      actor: { type: "user", userId: user._id, role: user.role },
      now,
    });
    if (!res.ok) {
      if (res.error === "conflict") continue;
      return { ok: false, error: "not_cancellable" };
    }
    if (!res.effects.includes("refund")) return { ok: true, order: res.order };
    await refundAfterCancel(order._id, now);
    // The cancel is committed: a failed re-read must not turn it into an error.
    const fresh = await findOrderForUser(i.number, user._id).catch(() => null);
    return { ok: true, order: fresh ?? res.order };
  }
  return { ok: false, error: "conflict" };
}

/** A failed refund never undoes the cancel: the order stays `refund_pending` for the cron. */
async function refundAfterCancel(orderId: ObjectId, now: Date): Promise<void> {
  try {
    const outcome = await executeRefund(orderId, now);
    log.info("cancel refund", { orderId: orderId.toHexString(), outcome });
  } catch (err) {
    log.error("cancel refund error", err, { orderId: orderId.toHexString() });
  }
}

/**
 * Puts the user's order's lines in their cart by the guest-merge rule (`mergeGuestCart`): the
 * larger quantity per slug, cut at 20 packs (`trimmed`; a full cart takes no new pack, and a
 * bigger line can cut the user's own last one), retired products dropped and listed in `removed`.
 * A line sold in another pack size is matched by its tablets (`reorderQty`).
 * Idempotent, so a double tap does not double the cart.
 */
export async function reorder(i: {
  user: UserDoc;
  number: string;
  now: Date;
}): Promise<
  { ok: true; cart: CartView & { trimmed: boolean } } | { ok: false; error: "not_found" }
> {
  const order = await findOrderForUser(i.number, i.user._id);
  if (!order) return { ok: false, error: "not_found" };
  const now = await getPurchasableBySlugs(order.lines.map((l) => l.slug));
  const lines = order.lines.map((l) => {
    const p = now.get(l.slug);
    return { slug: l.slug, qty: p ? reorderQty(l, p.packLabel) : l.qty };
  });
  return { ok: true, cart: await mergeGuestCart(i.user._id, lines, i.now) };
}
