import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { findClaims } from "../../../tests/helpers/claims";
import { mockParams } from "../../../tests/helpers/navigation-mocks";
import { ORDER_NUMBER, orderViewOf } from "../../../tests/helpers/order-view";
import { OrderDetail } from "./order-detail";
import { getOrder } from "./orders-api";
import { markConfirming } from "./pay-attempt";

vi.mock("./orders-api", () => ({
  getOrder: vi.fn(),
}));

const get = vi.mocked(getOrder);
const text = () => document.body.textContent ?? "";

async function show(order = orderViewOf("placed")) {
  get.mockResolvedValue({ ok: true, order });
  render(<OrderDetail />);
  await screen.findByRole("heading", { level: 1 });
}

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  mockParams.value = { number: ORDER_NUMBER };
});

describe("the order page", () => {
  it("a placed order: the prescription head, the slip and the timeline", async () => {
    await show();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "We’re checking your prescription",
    );
    expect(text()).toContain(ORDER_NUMBER);
    expect(text()).toContain("2 packs");
    expect(text()).toContain("₹774");
    expect(screen.getByRole("heading", { name: "Order status" })).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith(ORDER_NUMBER);
  });

  it("a cash-on-delivery order never mentions online payment, refunds, UPI or cards", async () => {
    for (const status of ["placed", "packed", "shipped", "cancelled"] as const) {
      document.body.innerHTML = "";
      await show(orderViewOf(status, { canCancel: status === "placed" }));
      expect(text()).not.toMatch(/refund|online|razorpay|upi|card\b|paid/i);
      expect(findClaims(text())).toEqual([]);
    }
    expect(text()).toContain("Cash on delivery");
  });

  it("an order on hold marks the prescription step as rejected and offers a new upload", async () => {
    await show(orderViewOf("on_hold"));
    const held = document.querySelector(".tl-item.is-hold");
    expect(held).not.toBeNull();
    expect(held!.textContent).toContain("On hold: prescription not approved");
    expect(held!.getAttribute("aria-current")).toBe("step");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "We need a new prescription",
    );
    expect(screen.getByRole("link", { name: "Upload a new prescription" })).toHaveAttribute(
      "href",
      "/account/prescriptions",
    );
    expect(text()).toContain("The prescription is more than 6 months old.");
    expect(text()).not.toMatch(/payment is safe|refund/i);
  });

  it("an order the API does not know is a calm not-found with a way back", async () => {
    get.mockResolvedValue({ ok: false, error: "not_found" });
    render(<OrderDetail />);
    expect(await screen.findByText("We couldn’t find this order.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "See your orders" })).toHaveAttribute(
      "href",
      "/account/orders",
    );
  });

  it("signed out asks for a sign-in that returns here; a failed load can be retried", async () => {
    get.mockResolvedValue({ ok: false, error: "unauthenticated" });
    render(<OrderDetail />);
    const link = await screen.findByRole("link", { name: "Sign in" });
    expect(link.getAttribute("href")).toBe(
      `/login?next=${encodeURIComponent(`/order/${ORDER_NUMBER}`)}`,
    );
    document.body.innerHTML = "";
    get.mockResolvedValueOnce({ ok: false, error: "network" });
    render(<OrderDetail />);
    const retry = await screen.findByRole("button", { name: "Try again" });
    get.mockResolvedValue({ ok: true, order: orderViewOf("placed") });
    await userEvent.click(retry);
    expect(await screen.findByRole("heading", { name: "Order status" })).toBeInTheDocument();
  });
});

describe("an online order", () => {
  const prepaid = (status: "pending_payment" | "placed", extra = {}) =>
    orderViewOf(status, {
      payment: { method: "prepaid", status: status === "placed" ? "paid" : "pending" },
      canPay: status === "pending_payment",
      ...extra,
    });

  it("unpaid: Awaiting payment", async () => {
    await show(prepaid("pending_payment"));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Waiting for your payment");
    expect(text()).toContain("Awaiting payment");
  });

  it("paid: Paid online, and the refund sentence while the pharmacist can still refuse", async () => {
    await show(prepaid("placed"));
    expect(text()).toContain("Paid online");
    expect(text()).toContain("If the pharmacist can’t approve this order, you get a full refund.");
  });

  it("cancelled with a refund under way, then refunded", async () => {
    const cancelled = (status: "refund_pending" | "refunded") =>
      orderViewOf("cancelled", {
        payment: { method: "prepaid", status },
        canCancel: false,
        cancel: { reason: "ordered_by_mistake", note: null, by: "customer" },
      });
    await show(cancelled("refund_pending"));
    expect(text()).toContain("Refund in progress");
    expect(text()).toContain("₹774 is on its way back to the account you paid from.");
    expect(text()).toContain("Reason: I ordered by mistake.");
    document.body.innerHTML = "";
    await show(cancelled("refunded"));
    expect(text()).toContain("Refunded");
    expect(text()).toContain("₹774 was refunded to the account you paid from.");
  });

  it("an unconfirmed payment shows confirming, never Pay now or payment failed", async () => {
    markConfirming(ORDER_NUMBER);
    await show(prepaid("pending_payment"));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Confirming your payment");
    expect(text()).toContain("Confirming payment");
    expect(text()).toContain("The payment was sent. We’re waiting for the gateway to confirm it.");
    expect(screen.queryByRole("button", { name: "Pay now" })).toBeNull();
    expect(text()).not.toMatch(/fail/i);
  });

  it("once the server has moved the order on, the note is dropped and the page says so", async () => {
    markConfirming(ORDER_NUMBER);
    await show(prepaid("placed"));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "We’re checking your prescription",
    );
    expect(sessionStorage.getItem("aarv-pay-confirming-v1")).toBeNull();
  });

  it("a cancelled online order not confirmed paid never says nothing was charged", async () => {
    // An unconfirmed payment that the 60-minute sweep cancelled, or a late UPI one the webhook has
    // not applied yet: money may have been taken.
    await show(
      orderViewOf("cancelled", {
        payment: { method: "prepaid", status: "pending" },
        canCancel: false,
        cancel: { reason: "payment_not_completed", note: null, by: "system" },
      }),
    );
    expect(text()).not.toMatch(/nothing was charged|not charged/i);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Order cancelled");
    expect(text()).toContain(
      "If a payment has already been taken, it goes back to the account you paid from in 5–7 working days.",
    );
    expect(text()).toContain("Payment not confirmed");
    expect(findClaims(text())).toEqual([]);
  });

  it("a confirming payment never says to pay online on the page, the timeline included", async () => {
    markConfirming(ORDER_NUMBER);
    await show(prepaid("pending_payment"));
    expect(text()).not.toMatch(/to pay online/i);
    expect(document.querySelector(".tl-text")?.textContent).toBe(
      "The payment was sent. We’re waiting for the gateway to confirm it.",
    );
  });

  it("the held-order note is a plain paragraph, not a live region (the page has one: announce)", async () => {
    await show(orderViewOf("on_hold"));
    expect(document.querySelector(".note--hold")).not.toBeNull();
    expect(document.querySelector('[role="status"], [aria-live]')).toBeNull();
  });

  it("a confirming note for another order does not make this one confirming", async () => {
    markConfirming("AAR-2612-99999");
    await show(prepaid("pending_payment"));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Waiting for your payment");
  });

  it("findClaims is empty for the online states", async () => {
    await show(prepaid("pending_payment"));
    expect(findClaims(text())).toEqual([]);
  });
});
