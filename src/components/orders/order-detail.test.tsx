import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchSessionState } from "@/components/auth/session-state";
import { announce, clearAnnouncement } from "@/components/feedback/live-region";
import { payOnline } from "@/components/checkout/pay-online";
import { cartStore } from "@/lib/cart/store";
import { findClaims } from "../../../tests/helpers/claims";
import { mockParams } from "../../../tests/helpers/navigation-mocks";
import { ORDER_NUMBER, orderViewOf } from "../../../tests/helpers/order-view";
import type { OrderView } from "@/server/orders/view";
import { OrderDetail, POLL_MAX, POLL_MS } from "./order-detail";
import { notifyClause, ORDER_COPY } from "./order-copy";
import { cancelOrder, getOrder, payOrder, reorder } from "./orders-api";
import { markConfirming, markTried } from "./pay-attempt";

vi.mock("./orders-api", () => ({
  getOrder: vi.fn(),
  cancelOrder: vi.fn(),
  reorder: vi.fn(),
  payOrder: vi.fn(),
  listOrders: vi.fn(),
}));
vi.mock("@/components/checkout/pay-online", () => ({ payOnline: vi.fn() }));
vi.mock("@/components/feedback/live-region", () => ({
  announce: vi.fn(),
  clearAnnouncement: vi.fn(),
}));
vi.mock("@/components/auth/session-state", () => ({ fetchSessionState: vi.fn() }));
const session = vi.mocked(fetchSessionState);

const get = vi.mocked(getOrder);
const cancel = vi.mocked(cancelOrder);
const again = vi.mocked(reorder);
const pay = vi.mocked(payOrder);
const click = (name: string | RegExp) => userEvent.click(screen.getByRole("button", { name }));
const text = () => document.body.textContent ?? "";

async function show(order = orderViewOf("placed"), answerAfterMs = 0) {
  if (answerAfterMs === 0) get.mockResolvedValue({ ok: true, order });
  else
    get.mockImplementation(
      () => new Promise((r) => setTimeout(() => r({ ok: true, order }), answerAfterMs)),
    );
  render(<OrderDetail />);
  // The loading state has the same h1, so wait for it to end, then for the heading.
  await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
  await screen.findByRole("heading", { level: 1 });
  await act(async () => {}); // effects flushed: the page's listeners are attached
}

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  mockParams.value = { number: ORDER_NUMBER };
  session.mockResolvedValue({ state: "in", name: "Asha", id: "aaa" });
  vi.spyOn(cartStore, "signIn").mockResolvedValue({ trimmed: false, removed: [] });
});

describe("the test's show()", () => {
  // The loading state has the same h1 ("Your order") as the order, so waiting for the heading
  // returned before a slow answer drew the order: the bfcache cancel test then found no "Cancel
  // order" button on a loaded CI runner (H16 flake triage).
  it("returns only once the order is drawn, however late the answer comes", async () => {
    await show(orderViewOf("placed"), 50);
    expect(screen.getByRole("button", { name: "Cancel order" })).toBeInTheDocument();
  });
});

describe("the order page", () => {
  it("says what one pack holds, and one strip for an order placed before packs", async () => {
    const strip = { packLabel: "Strip of 10 tablets" };
    const o = orderViewOf("placed");
    await show({ ...o, lines: [{ ...o.lines[0]!, ...strip, stripsPerPack: 3 }] });
    expect(document.querySelector(".line-pack")?.textContent).toBe(
      "Pack of 3\u00a0strips (30\u00a0tablets)",
    );
    document.body.innerHTML = "";
    await show({ ...o, lines: [{ ...o.lines[0]!, ...strip, stripsPerPack: undefined }] });
    expect(document.querySelector(".line-pack")?.textContent).toBe("Strip of 10\u00a0tablets");
    document.body.innerHTML = "";
    await show({ ...o, lines: [{ ...o.lines[0]!, packLabel: "5 ml", stripsPerPack: 1 }] });
    expect(document.querySelector(".line-pack")?.textContent).toBe("5\u00a0ml bottle");
  });

  it("a line of several packs shows the price each, as the prototype does; one pack shows none", async () => {
    await show();
    expect(document.querySelector(".line-price .each")?.textContent).toBe("₹854 each");
    const { unmount } = render(<span />);
    unmount();
    document.body.innerHTML = "";
    const one = orderViewOf("placed");
    await show({ ...one, lines: one.lines.map((l) => ({ ...l, qty: 1 })) });
    expect(document.querySelector(".line-price .each")).toBeNull();
  });

  it("a placed order: the prescription head, the slip and Cancel order", async () => {
    await show();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "We’re checking your prescription",
    );
    expect(text()).toContain(ORDER_NUMBER);
    expect(text()).toContain("2 packs");
    expect(text()).toContain("₹1,708");
    expect(screen.getByRole("heading", { name: "Order status" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel order" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Re-order" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Pay now" })).toBeNull();
    expect(get).toHaveBeenCalledWith(ORDER_NUMBER);
  });

  it("tells the customer how they will hear, by the channels they have verified", async () => {
    const sub = () => document.querySelector(".band-sub")!.textContent;
    await show(orderViewOf("placed", { notify: { sms: true, email: true } }));
    expect(sub()).toBe(
      "A pharmacist is checking that your prescription covers each medicine. We’ll text and email you when your order is approved, then pack your medicines.",
    );
    expect(findClaims(text())).toEqual([]);
  });

  it.each([
    [{ sms: true, email: false }, "We’ll text you when your order is approved"],
    [{ sms: false, email: true }, "We’ll email you when your order is approved"],
  ])("says only the channel the customer has (%j)", async (notify, words) => {
    await show(orderViewOf("placed", { notify }));
    expect(document.querySelector(".band-sub")!.textContent).toContain(
      `${words}, then pack your medicines.`,
    );
  });

  it("with no verified channel promises no message and keeps the plain sentence", async () => {
    await show(orderViewOf("placed", { notify: { sms: false, email: false } }));
    const sub = document.querySelector(".band-sub")!.textContent!;
    expect(sub).toBe(
      "A pharmacist is checking that your prescription covers each medicine. When your order is approved, we pack your medicines.",
    );
    expect(sub).not.toMatch(/text|email/i);
  });

  it("builds the clause from the channels", () => {
    expect(notifyClause({ sms: true, email: true })).toBe(
      "We’ll text and email you when your order is approved, then pack your medicines.",
    );
    expect(notifyClause({ sms: true, email: false })).toMatch(/^We’ll text you when/);
    expect(notifyClause({ sms: false, email: true })).toMatch(/^We’ll email you when/);
    expect(notifyClause({ sms: false, email: false })).toBeNull();
  });

  it("a packed order has no Cancel order, and says why and where to get help (V2 m3)", async () => {
    await show(orderViewOf("packed", { canCancel: false }));
    expect(screen.queryByRole("button", { name: "Cancel order" })).toBeNull();
    expect(screen.getByRole("button", { name: "Re-order" })).toBeInTheDocument();
    expect(text()).toContain(ORDER_COPY.actions.packedWhy);
    expect(screen.getByRole("link", { name: ORDER_COPY.actions.help })).toHaveAttribute(
      "href",
      "/contact",
    );
  });

  it("a delivered cash order shows as paid in cash once the cash is recorded (V3 M1)", async () => {
    const delivered = orderViewOf("delivered", { canCancel: false });
    await show(delivered);
    expect(text()).not.toContain(ORDER_COPY.payment.paidCash);
    document.body.innerHTML = "";
    await show({ ...delivered, payment: { ...delivered.payment, codCollected: true } });
    expect(text()).toContain(ORDER_COPY.payment.paidCash);
    expect(text()).not.toMatch(/unpaid|not paid|to pay/i);
    expect(findClaims(text())).toEqual([]);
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

  it("cancelling with a reason sends it, closes the dialog, returns focus and announces", async () => {
    await show();
    cancel.mockResolvedValue({
      ok: true,
      order: orderViewOf("cancelled", {
        cancel: { reason: "prescription_changed", by: "customer" },
      }),
    });
    await click("Cancel order");
    const dialog = await screen.findByRole("dialog", { name: "Cancel this order?" });
    expect(
      within(dialog).getByText("You can cancel until the order is packed.", { exact: false }),
    ).toBeInTheDocument();
    expect(
      within(dialog)
        .getAllByRole("radio")
        .map((r) => r.closest("label")?.textContent),
    ).toEqual([
      "I ordered by mistake",
      "I need to change items or quantities",
      "I need a different delivery address",
      "My doctor changed the prescription",
      "Something else",
    ]);
    await userEvent.click(
      within(dialog).getByRole("radio", { name: "My doctor changed the prescription" }),
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel order" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(cancel).toHaveBeenCalledWith(ORDER_NUMBER, { reason: "prescription_changed" });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Order cancelled");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 })),
    );
    expect(announce).toHaveBeenCalledWith("Order cancelled.");
    expect(screen.queryByRole("button", { name: "Cancel order" })).toBeNull();
  });

  it("dismissing the cancel dialog returns focus to the Cancel order button (Keep order, Escape, the close button)", async () => {
    await show();
    for (const dismiss of [
      () => click("Keep order"),
      () => userEvent.keyboard("{Escape}"),
      () => userEvent.click(screen.getByRole("button", { name: "Keep the order and close" })),
    ]) {
      await click("Cancel order");
      await screen.findByRole("dialog");
      await dismiss();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel order" })),
      );
    }
    expect(cancel).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(screen.getByRole("heading", { level: 1 }));
  });

  it("the Cancel order button on a held order's note gets focus back too", async () => {
    await show(orderViewOf("on_hold"));
    await click("Cancel order");
    await screen.findByRole("dialog");
    await click("Keep order");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel order" })),
    );
  });

  it("pressing Cancel order twice sends one request and keeps the dialog busy until it answers", async () => {
    await show();
    let answer!: (r: Awaited<ReturnType<typeof cancelOrder>>) => void;
    cancel.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await click("Cancel order");
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("radio", { name: "I ordered by mistake" }));
    const submit = within(dialog).getByRole("button", { name: "Cancel order" });
    await userEvent.click(submit);
    await userEvent.click(submit);
    await userEvent.keyboard("{Enter}");
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByRole("button", { name: "Cancelling…" })).toBeInTheDocument();
    answer({ ok: true, order: orderViewOf("cancelled") });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("submitting without a reason asks for one and sends nothing; the note shows for Something else", async () => {
    await show();
    await click("Cancel order");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByLabelText(/Tell us more/)).toBeNull();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel order" }));
    expect(await within(dialog).findByText("Choose a reason to cancel.")).toBeInTheDocument();
    expect(cancel).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("radio", { name: "Something else" }));
    const note = within(dialog).getByLabelText(/Tell us more/);
    await userEvent.type(note, "Changed my mind");
    cancel.mockResolvedValue({ ok: true, order: orderViewOf("cancelled") });
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel order" }));
    await waitFor(() =>
      expect(cancel).toHaveBeenCalledWith(ORDER_NUMBER, {
        reason: "other",
        note: "Changed my mind",
      }),
    );
  });

  it("a cancel the server refuses (already packed) says so and refreshes the order", async () => {
    await show();
    cancel.mockResolvedValue({ ok: false, error: "not_cancellable" });
    get.mockResolvedValue({ ok: true, order: orderViewOf("packed", { canCancel: false }) });
    await click("Cancel order");
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("radio", { name: "I ordered by mistake" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel order" }));
    expect(
      await screen.findByText(
        "This order is already being packed, so it can’t be cancelled here. Contact us for help.",
      ),
    ).toBeInTheDocument();
  });

  it.each([
    [
      "payment_check_unavailable",
      "We’re checking your payment. Please try again in a few minutes.",
    ],
    [
      "payment_received",
      "Your payment has just come through, so your order is placed. You can still cancel it for a full refund.",
    ],
  ])("a cancel answered %s says so in the dialog", async (error, text) => {
    await show();
    cancel.mockResolvedValue({ ok: false, error });
    await click("Cancel order");
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("radio", { name: "I ordered by mistake" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel order" }));
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it("an order on hold says what settles it, by when, and never asks for an upload", async () => {
    const held = orderViewOf("on_hold");
    await show(held);
    const step = document.querySelector(".tl-item.is-hold")!;
    expect(step.textContent).toContain("On hold: a question about your prescription");
    expect(step.getAttribute("aria-current")).toBe("step");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Your order is on hold");
    expect(text()).toContain("The prescription is more than 6 months old.");
    expect(text()).toContain(
      "Contact customer care with your order number. If it is not settled by 17 Dec 2026, 12:15 pm, the order is cancelled. You can also order again with a new prescription.",
    );
    expect(screen.getByRole("link", { name: "Contact customer care" })).toHaveAttribute(
      "href",
      "/contact",
    );
    expect(screen.getByRole("button", { name: "Re-order" })).toBeInTheDocument();
    const note = () => document.querySelector(".note--hold")!.textContent!;
    expect(note()).not.toMatch(/upload|refund|pharmacist/i);
    document.body.innerHTML = "";
    // Paid online: refunded only if it is cancelled, so no refund is said to be under way.
    const payment = { method: "prepaid", status: "refund_pending", codCollected: false } as const;
    await show({ ...held, payment });
    expect(note()).toContain("the order is cancelled and your payment is refunded in full.");
    expect(text()).toContain("Paid online");
    expect(text()).not.toMatch(/refund in progress|upload a/i);
    expect(findClaims(text())).toEqual([]);
  });

  it("re-order puts the lines in the cart, announces and links to the cart", async () => {
    await show();
    again.mockResolvedValue({
      ok: true,
      cart: { lines: [], totals: {}, removed: [] } as never,
      trimmed: false,
    });
    await click("Re-order");
    expect(await screen.findByRole("link", { name: "View cart" })).toHaveAttribute("href", "/cart");
    expect(again).toHaveBeenCalledWith(ORDER_NUMBER);
    expect(cartStore.signIn).toHaveBeenCalled();
    // Spoken once, through announce(); the note is plain text, not a second live region.
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith("Added to your cart.");
    expect(document.querySelector('[role="status"], [aria-live]')).toBeNull();
  });

  it("a failed re-order is announced once and is not a live region either", async () => {
    await show();
    again.mockResolvedValue({ ok: false, error: "network" });
    await click("Re-order");
    expect(
      await screen.findByText("We couldn’t add these to your cart. Try again."),
    ).toBeInTheDocument();
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith("We couldn’t add these to your cart. Try again.");
    expect(document.querySelector('[role="status"], [aria-live]')).toBeNull();
  });

  it("a trimmed or removed re-order says what did not fit", async () => {
    await show();
    again.mockResolvedValue({
      ok: true,
      cart: { lines: [], totals: {}, removed: ["old-pack"] } as never,
      trimmed: true,
    });
    await click("Re-order");
    expect(await screen.findByText(/Some packs did not fit/)).toBeInTheDocument();
    expect(screen.getByText(/no longer sold was not added/)).toBeInTheDocument();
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
    await vi.waitFor(() => expect(document.activeElement?.id).toBe("ord-title"));
  });

  it("announces a failed load every time, and a failed retry keeps focus on the message", async () => {
    get.mockResolvedValue({ ok: false, error: "network" });
    render(<OrderDetail />);
    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await vi.waitFor(() => expect(document.activeElement?.id).toBe("order-failed"));
    expect(
      vi.mocked(announce).mock.calls.filter(([m]) => m.includes("couldn’t load")),
    ).toHaveLength(2);
  });
});

describe("an online order", () => {
  const prepaid = (status: "pending_payment" | "placed", extra = {}) =>
    orderViewOf(status, {
      payment: {
        method: "prepaid",
        status: status === "placed" ? "paid" : "pending",
        codCollected: false,
      },
      canPay: status === "pending_payment",
      ...extra,
    });

  it("unpaid: Awaiting payment and Pay now, which opens the stored gateway order", async () => {
    await show(prepaid("pending_payment"));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Waiting for your payment");
    expect(text()).toContain("Awaiting payment");
    const handoff = {
      gatewayOrderId: "order_1",
      amountPaise: 77400,
      keyId: "key",
      number: ORDER_NUMBER,
    };
    pay.mockResolvedValue({ ok: true, payment: handoff });
    await click("Pay now");
    await waitFor(() => expect(payOnline).toHaveBeenCalledWith(handoff, { number: ORDER_NUMBER }));
    expect(pay).toHaveBeenCalledWith(ORDER_NUMBER);
  });

  it("back from a payment that did not go through, it says so and offers Pay now (V2 m2)", async () => {
    markTried(ORDER_NUMBER);
    await show(prepaid("pending_payment"));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      ORDER_COPY.head.payFailed.title,
    );
    expect(text()).toContain(ORDER_COPY.head.payFailed.sub);
    // A UPI payment approved after the window closed is captured later: never claim none was taken.
    expect(text()).not.toMatch(/no money|nothing (was|has been) (taken|charged)/i);
    expect(screen.getByRole("button", { name: "Pay now" })).toBeInTheDocument();
  });

  it("never names a failure without a try from this tab, or once the server has the payment", async () => {
    await show(prepaid("pending_payment"));
    expect(text()).not.toContain(ORDER_COPY.head.payFailed.title);
    document.body.innerHTML = "";
    markTried(ORDER_NUMBER);
    await show(prepaid("placed"));
    expect(text()).not.toContain(ORDER_COPY.head.payFailed.title);
    expect(sessionStorage.length).toBe(0); // the order moved on: the note is gone
  });

  it("pressing Pay now twice opens one payment", async () => {
    await show(prepaid("pending_payment"));
    pay.mockResolvedValue({
      ok: true,
      payment: {
        gatewayOrderId: "order_1",
        amountPaise: 77400,
        keyId: "key",
        number: ORDER_NUMBER,
      },
    });
    vi.mocked(payOnline).mockReturnValue(new Promise(() => {}));
    const button = screen.getByRole("button", { name: "Pay now" });
    await userEvent.click(button);
    await userEvent.click(button);
    await waitFor(() => expect(payOnline).toHaveBeenCalledTimes(1));
    expect(pay).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Opening Razorpay…" })).toBeInTheDocument();
  });

  it("Pay now that is refused as not payable refreshes the order and says so", async () => {
    await show(prepaid("pending_payment"));
    pay.mockResolvedValue({ ok: false, error: "not_payable" });
    get.mockResolvedValue({ ok: true, order: prepaid("placed") });
    await click("Pay now");
    expect(
      await screen.findByText("This order can’t be paid now. We’ve refreshed it."),
    ).toBeInTheDocument();
    expect(payOnline).not.toHaveBeenCalled();
  });

  it("paid: Paid online, and the refund sentence while the pharmacist can still refuse", async () => {
    await show(prepaid("placed"));
    expect(text()).toContain("Paid online");
    expect(text()).toContain("If the pharmacist can’t approve this order, you get a full refund.");
    expect(screen.queryByRole("button", { name: "Pay now" })).toBeNull();
  });

  it("an unpaid order on a rejected prescription never asks for payment (build D4)", async () => {
    markTried(ORDER_NUMBER); // nor "use Pay now", after a payment this tab saw fail
    const order = prepaid("pending_payment", { canPay: false, rx: orderViewOf("on_hold").rx });
    await show(order);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Prescription not approved");
    expect(text()).not.toMatch(/pay now|to place it|awaiting payment|waiting for|to pay online/i);
    const steps = [...document.querySelectorAll(".tl-item")].map((s) => s.textContent);
    expect(steps).toEqual(["Checking its paymentThis order can’t be paid for."]);
    expect([...document.querySelectorAll(".tag")].map((t) => t.textContent)).toEqual(
      expect.arrayContaining(["Prescription not approved", "Payment not confirmed"]),
    );
    expect(screen.queryByRole("button", { name: "Pay now" })).toBeNull();
  });

  it("cancelled by a rejected prescription: says so, why, the refund and how to order again (build D4)", async () => {
    const base = orderViewOf("on_hold").rx!;
    const view = (reason: "unreadable" | "other", payment: OrderView["payment"]) =>
      orderViewOf("cancelled", {
        payment,
        canCancel: false,
        cancel: { reason: "prescription_rejected", by: "staff" },
        rx: { ...base, rejection: { reason, note: null } },
      });
    const { payment } = prepaid("placed");
    await show(view("unreadable", { ...payment, status: "refund_pending" }));
    const sub = document.querySelector(".band-sub")!.textContent!;
    expect(sub).toMatch(
      /^We couldn’t approve the prescription for this order\. ₹.* on its way back/,
    );
    expect(text()).toContain("We couldn’t approve your prescription, so this order is cancelled.");
    expect(text()).toContain("We couldn’t read the prescription clearly.");
    expect(text()).toContain("To order again, upload a new prescription");
    expect(text()).not.toMatch(/pharmacist/i);
    expect(findClaims(text())).toEqual([]);
    expect(screen.getByRole("link", { name: "Upload a new prescription" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Re-order" })).toBeInTheDocument();
    document.body.innerHTML = "";
    await show(view("other", orderViewOf("placed").payment));
    expect(document.querySelector(".band-sub")!.textContent).toBe(
      "We couldn’t approve the prescription for this order. Nothing was charged.",
    );
  });

  it("cancelled with a refund under way, then refunded", async () => {
    const cancelled = (status: "refund_pending" | "refunded") =>
      orderViewOf("cancelled", {
        payment: { method: "prepaid", status, codCollected: false },
        canCancel: false,
        cancel: { reason: "ordered_by_mistake", by: "customer" },
      });
    await show(cancelled("refund_pending"));
    expect(text()).toContain("Refund in progress");
    expect(text()).toContain("₹1,708 is on its way back to the account you paid from.");
    expect(text()).toContain("Reason: I ordered by mistake.");
    document.body.innerHTML = "";
    await show(cancelled("refunded"));
    expect(text()).toContain("Refunded");
    expect(text()).toContain(
      "We refunded ₹1,708 to the account you paid from. It can take 5–7 working days to show there.",
    );
  });

  it("an unconfirmed payment shows confirming, never Pay now or payment failed, then follows the order", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      markConfirming(ORDER_NUMBER);
      await show(prepaid("pending_payment"));
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Confirming your payment");
      expect(text()).toContain("Confirming payment");
      expect(screen.queryByRole("button", { name: "Pay now" })).toBeNull();
      expect(text()).not.toMatch(/fail/i);
      get.mockResolvedValue({ ok: true, order: prepaid("placed") });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      await waitFor(() =>
        expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
          "We’re checking your prescription",
        ),
      );
      expect(announce).toHaveBeenCalledWith("Payment confirmed. Your order is placed.");
      expect(sessionStorage.getItem("aarv-pay-confirming-v1")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("polls a confirming payment 24 times, then stops and offers Check again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      markConfirming(ORDER_NUMBER);
      await show(prepaid("pending_payment"));
      expect(get).toHaveBeenCalledTimes(1);
      for (let i = 0; i < POLL_MAX; i++) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(POLL_MS);
        });
      }
      expect(get).toHaveBeenCalledTimes(1 + POLL_MAX);
      expect(screen.getByRole("button", { name: "Check again" })).toBeInTheDocument();
      // No further reads, however long the page stays open.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10 * POLL_MS);
      });
      expect(get).toHaveBeenCalledTimes(1 + POLL_MAX);
      // Check again reads once and starts a new round of polls.
      await click("Check again");
      expect(get).toHaveBeenCalledTimes(2 + POLL_MAX);
      expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(POLL_MS);
      });
      expect(get).toHaveBeenCalledTimes(3 + POLL_MAX);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a hidden tab does not poll or use up the tries, and reads once when it is shown again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    try {
      markConfirming(ORDER_NUMBER);
      await show(prepaid("pending_payment"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10 * POLL_MS);
      });
      expect(get).toHaveBeenCalledTimes(1);
      get.mockResolvedValue({ ok: true, order: prepaid("placed") });
      hidden.mockReturnValue(false);
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
          "We’re checking your prescription",
        ),
      );
    } finally {
      hidden.mockRestore();
      vi.useRealTimers();
    }
  });

  it("a cancelled online order not confirmed paid never says nothing was charged", async () => {
    // An unconfirmed payment that the 60-minute sweep cancelled, or a late UPI one the webhook has
    // not applied yet: money may have been taken.
    await show(
      orderViewOf("cancelled", {
        payment: { method: "prepaid", status: "pending", codCollected: false },
        canCancel: false,
        cancel: { reason: "payment_not_completed", by: "system" },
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

  it("a stale confirming note is cleared by the first load once the server has moved the order on", async () => {
    markConfirming(ORDER_NUMBER);
    expect(sessionStorage.getItem("aarv-pay-confirming-v1")).not.toBeNull();
    await show(prepaid("placed"));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "We’re checking your prescription",
    );
    expect(text()).not.toContain("Confirming");
    expect(sessionStorage.getItem("aarv-pay-confirming-v1")).toBeNull();
    // Nothing polls: the order is no longer pending payment.
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("a confirming note for another order does not hide Pay now here", async () => {
    markConfirming("AAR-2612-99999");
    await show(prepaid("pending_payment"));
    expect(screen.getByRole("button", { name: "Pay now" })).toBeInTheDocument();
  });

  it("findClaims is empty for the online states", async () => {
    await show(prepaid("pending_payment"));
    expect(findClaims(text())).toEqual([]);
  });
});

describe("what the page says about the money and the prescription (final check)", () => {
  const online = (status: OrderView["payment"]["status"]) =>
    ({ method: "prepaid", status, codCollected: false }) as const;
  const cash = (codCollected: boolean) =>
    ({ method: "cod", status: "pending", codCollected }) as const;
  const label = () => document.querySelector(".sum-total dt")!.textContent;

  it("cancelling a held, paid order names the amount that goes back", async () => {
    await show(orderViewOf("on_hold", { payment: online("refund_pending") }));
    await click("Cancel order");
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(
      "₹1,708 goes back to the account you paid from in 5–7 working days.",
    );
    expect(dialog).not.toHaveTextContent("If a payment has already been taken");
  });

  it.each([
    ["pending_payment", online("pending"), "Total payable"],
    ["placed", cash(false), "Total payable"],
    ["shipped", cash(false), "Total payable"],
    ["placed", online("paid"), "Amount paid"],
    ["on_hold", online("refund_pending"), "Amount paid"],
    ["delivered", online("paid"), "Amount paid"],
    ["delivered", online("refunded"), "Amount paid"],
    ["cancelled", online("refunded"), "Amount paid"],
    ["cancelled", online("pending"), "Order total"],
    ["cancelled", cash(false), "Order total"],
    ["delivered", cash(false), "Order total"],
    ["delivered", cash(true), "Amount paid"],
  ] as const)("a %s order (%j) calls its total %s", async (status, payment, words) => {
    await show(orderViewOf(status, { payment }));
    expect(label()).toBe(words);
  });

  it("never says payable while a payment is confirming or the order can't be paid for", async () => {
    markConfirming(ORDER_NUMBER);
    const unpaid = orderViewOf("pending_payment", { payment: online("pending") });
    await show(unpaid);
    expect(label()).toBe("Order total");
    document.body.innerHTML = "";
    sessionStorage.clear();
    await show({ ...unpaid, rx: { ...unpaid.rx!, status: "rejected" } });
    expect(label()).toBe("Order total");
  });

  it.each([
    [online("refund_pending"), false, "A refund of ₹1,708 to the account you paid from is due."],
    [online("refunded"), false, "We refunded ₹1,708 to the account you paid from."],
    [cash(true), false, "We will hand back the ₹1,708 you paid in cash."],
    [cash(false), false, "We will hand back any cash you paid on delivery."],
    [cash(true), true, "Your cash has been handed back."],
  ])(
    "an approved return says so and where the money is (%j, settled %s)",
    async (p, settled, s) => {
      await show(orderViewOf("delivered", { payment: p, return: { settled } }));
      expect(document.querySelector(".band-sub")!.textContent).toBe(
        `Delivered on 10 Dec 2026. Your return is approved. ${s}`,
      );
      expect(findClaims(text())).toEqual([]);
    },
  );

  it.each([
    ["system", "prescription_not_approved"],
    ["customer", "ordered_by_mistake"],
    ["staff", "other"],
  ] as const)(
    "a revoke that held the order, then a cancel by %s: the prescription reads rejected, with why",
    async (by, reason) => {
      const step = (key: "placed" | "confirmed" | "cancelled", bad = false) =>
        ({ key, state: bad ? "bad" : "done", at: "2026-12-10T06:45:00.000Z" }) as const;
      const rx = { key: "rx", state: "bad", rx: "rejected", at: step("placed").at } as const;
      await show(
        orderViewOf("cancelled", {
          rx: orderViewOf("on_hold").rx,
          cancel: { reason, by },
          timeline: [step("placed"), step("confirmed"), rx, step("cancelled", true)],
        }),
      );
      const box = screen.getByRole("heading", { name: "Prescription" }).parentElement!;
      expect(box).toHaveTextContent("Rejected");
      expect(box).toHaveTextContent("The prescription is more than 6 months old.");
      expect(document.querySelector(".tl")).toHaveTextContent("Prescription not approved");
      expect(text()).not.toMatch(/Approved for this order|withdrew|not affected|On hold/);
      // Said to be why it ended only when it is: not for a cancel the customer or staff chose.
      const why = "We couldn’t approve the prescription, so the order was cancelled.";
      if (by === "system") {
        expect(text()).toContain(why);
        expect(document.querySelector(".band-sub")).toHaveTextContent(
          "We couldn’t approve the prescription for this order.",
        );
      } else expect(text()).not.toContain(why);
    },
  );

  it("an approval withdrawn after shipping does not call this order's prescription rejected", async () => {
    const rejected = orderViewOf("on_hold").rx!;
    const box = () => screen.getByRole("heading", { name: "Prescription" }).parentElement!;
    for (const status of ["shipped", "delivered"] as const) {
      document.body.innerHTML = "";
      await show(orderViewOf(status, { rx: rejected }));
      expect(box()).toHaveTextContent("Approved for this order");
      expect(box()).toHaveTextContent("This order is not affected");
      expect(text()).not.toMatch(/Rejected|more than 6 months old/);
    }
    document.body.innerHTML = "";
    // Returned to sender: the same approval, but the order did end, so nothing says "not affected".
    const timeline = orderViewOf("shipped").timeline;
    await show(orderViewOf("cancelled", { rx: rejected, timeline }));
    expect(box()).toHaveTextContent("Approved for this order");
    expect(text()).not.toMatch(/Rejected|not affected/);
  });

  it("an approval withdrawn after the customer cancelled leaves the box and the timeline agreeing", async () => {
    const timeline = orderViewOf("confirmed").timeline.filter((s) => s.state === "done");
    const cancel = { reason: "ordered_by_mistake", by: "customer" } as const;
    await show(orderViewOf("cancelled", { rx: orderViewOf("on_hold").rx, timeline, cancel }));
    const box = screen.getByRole("heading", { name: "Prescription" }).parentElement!;
    expect(box).toHaveTextContent("Approved for this order");
    expect(box).toHaveTextContent("The prescription can’t be used for new orders.");
    expect(text()).not.toMatch(/Rejected|not affected/);
  });
});

describe("the order page on a shared device (P12 review I1b)", () => {
  const address = () => orderViewOf("placed").address.line1;
  const wake = async () => {
    await act(async () => {});
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  };

  it("a page restored from the back/forward cache drops the order at once and reloads", async () => {
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    try {
      await show();
      expect(text()).toContain(address());
      await act(async () => {}); // effects flushed: the watch knows the order shows
      act(
        () => void window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })),
      );
      expect(text()).not.toContain(address());
      expect(text()).not.toContain(ORDER_NUMBER);
      expect(clearAnnouncement).toHaveBeenCalled();
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      reload.mockRestore();
    }
  });

  it("a session that ended elsewhere, or another shopper, replaces the order with the sign-in message", async () => {
    await show();
    session.mockResolvedValue({ state: "in", name: "Bo", id: "bbb" });
    await wake();
    await waitFor(() => expect(text()).not.toContain(address()));
    expect(screen.getByRole("link", { name: /sign in/i })).toBeInTheDocument();
    document.body.innerHTML = "";
    await show();
    session.mockResolvedValue({ state: "out" });
    await wake();
    await waitFor(() => expect(text()).not.toContain(address()));
  });

  it("the same shopper waking the tab keeps the order", async () => {
    await show();
    await wake();
    expect(text()).toContain(address());
  });

  it("a session without a user id fails closed: no order is shown", async () => {
    session.mockResolvedValue({ state: "in", name: "Asha" });
    get.mockResolvedValue({ ok: true, order: orderViewOf("placed") });
    render(<OrderDetail />);
    expect(await screen.findByText(ORDER_COPY.failed)).toBeInTheDocument();
    expect(text()).not.toContain(address());
  });
});

describe("the order page: a cancel answered after the shopper left (P12 PR 4)", () => {
  const wake = async () => {
    await act(async () => {});
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  };
  for (const how of ["signs out elsewhere", "is restored from the back/forward cache"] as const) {
    it(`brings no order back when the page ${how} first`, async () => {
      const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
      try {
        await show();
        let finish!: (v: Awaited<ReturnType<typeof cancelOrder>>) => void;
        cancel.mockReturnValue(new Promise((r) => (finish = r)));
        await click("Cancel order");
        const dialog = await screen.findByRole("dialog", { name: "Cancel this order?" });
        await userEvent.click(within(dialog).getByRole("radio", { name: "I ordered by mistake" }));
        await userEvent.click(within(dialog).getByRole("button", { name: "Cancel order" }));
        if (how === "signs out elsewhere") {
          session.mockResolvedValue({ state: "out" });
          await wake();
        } else {
          await act(async () => {});
          act(
            () =>
              void window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })),
          );
        }
        await waitFor(() => expect(text()).not.toContain("12 Park Street"));
        await act(async () =>
          finish({
            ok: true,
            order: orderViewOf("cancelled", {
              cancel: { reason: "mistake", by: "customer" },
            }),
          }),
        );
        expect(text()).not.toContain("12 Park Street");
        expect(text()).not.toContain("Priya Sharma");
      } finally {
        reload.mockRestore();
      }
    });
  }
});
