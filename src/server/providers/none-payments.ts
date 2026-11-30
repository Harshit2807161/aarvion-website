import { GatewayError, type PaymentGateway } from "./types.ts";

const disabled = <T>(): Promise<T> => Promise.reject(new GatewayError("payments_disabled"));

/**
 * `PAYMENTS_PROVIDER=none`: online payments are off. Every call rejects with
 * `GatewayError("payments_disabled")` and no signature is ever valid. It is not a mock, so
 * production may use it (cash on delivery needs no gateway).
 */
export const nonePayments: PaymentGateway = {
  kind: "none",
  publicKeyId: null,
  createOrder: () => disabled(),
  fetchPayment: () => disabled(),
  fetchOrderPayments: () => disabled(),
  verifyPaymentSignature: () => false,
  verifyWebhookSignature: () => false,
  refund: () => disabled(),
  fetchRefund: () => disabled(),
};
