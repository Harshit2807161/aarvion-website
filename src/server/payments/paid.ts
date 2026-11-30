import type { GatewayPayment } from "../providers/types.ts";

/**
 * The one rule for "this gateway payment pays the order": `captured`, for exactly the order's
 * amount. An `authorized`, `failed` or `refunded` payment, or any other amount, never does.
 */
export function isPaid(payment: GatewayPayment, orderAmountPaise: number): boolean {
  return payment.status === "captured" && payment.amountPaise === orderAmountPaise;
}
