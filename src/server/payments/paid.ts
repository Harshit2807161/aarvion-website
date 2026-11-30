import type { GatewayPayment } from "../providers/types.ts";

/**
 * The one rule for "this gateway payment pays the order": `captured`, for exactly the order's
 * amount, with nothing refunded (a payment partly refunded from the dashboard is not paid). An
 * `authorized`, `failed` or `refunded` payment, or any other amount, never is.
 */
export function isPaid(payment: GatewayPayment, orderAmountPaise: number): boolean {
  return (
    payment.status === "captured" &&
    payment.amountPaise === orderAmountPaise &&
    payment.amountRefundedPaise === 0
  );
}
