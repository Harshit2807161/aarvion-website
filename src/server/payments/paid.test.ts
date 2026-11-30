import { describe, expect, it } from "vitest";
import type { GatewayPayment } from "../providers/types.ts";
import { isPaid } from "./paid.ts";

const pay = (
  status: GatewayPayment["status"],
  amountPaise = 45_000,
  amountRefundedPaise = 0,
): GatewayPayment => ({
  id: "pay_1",
  orderId: "order_1",
  amountPaise,
  amountRefundedPaise,
  status,
});

describe("isPaid", () => {
  it("is true only for a captured payment of exactly the order's amount", () => {
    expect(isPaid(pay("captured"), 45_000)).toBe(true);
    for (const status of ["created", "authorized", "refunded", "failed"] as const) {
      expect(isPaid(pay(status), 45_000)).toBe(false);
    }
    expect(isPaid(pay("captured", 44_999), 45_000)).toBe(false);
    expect(isPaid(pay("captured", 45_001), 45_000)).toBe(false);
  });
  it("is false once any part of the payment is refunded", () => {
    expect(isPaid(pay("captured", 45_000, 1), 45_000)).toBe(false);
    expect(isPaid(pay("captured", 45_000, 45_000), 45_000)).toBe(false);
  });
});
