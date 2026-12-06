import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cartTotals } from "@/server/catalogue/cart-totals";
import type { CheckoutView } from "@/server/orders/checkout";
import { addressView } from "../../../tests/helpers/address";
import { pricedLine } from "../../../tests/helpers/cart";
import { APPROVED } from "../../../tests/helpers/checkout-rx";
import { findClaims } from "../../../tests/helpers/claims";
import { placeOrder } from "./checkout-api";
import { payOnline } from "./pay-online";
import { CHECKOUT_KEY, ReviewStep } from "./review-step";
import type { CheckoutState } from "./stepper";

vi.mock("./checkout-api", () => ({ placeOrder: vi.fn() }));
const place = vi.mocked(placeOrder);
vi.mock("./pay-online", () => ({ payOnline: vi.fn() }));
const pay = vi.mocked(payOnline);

const LINES = [pricedLine(2)];
const ADDR = addressView({ id: "a".repeat(24) });
const viewOf = (over: Partial<CheckoutView> = {}): CheckoutView => ({
  cart: { lines: LINES, totals: cartTotals(LINES), removed: [] },
  cartRev: 3,
  addresses: [ADDR],
  rx: { needed: true, saved: [APPROVED], past: [] },
  payment: { onlineEnabled: false, codLimitPaise: 500_000, cod: { allowed: true, reason: null } },
  keyId: null,
  ...over,
});
const STATE: CheckoutState = {
  step: 4,
  done: new Set([1, 2, 3]),
  addressId: ADDR.id,
  rxId: APPROVED.id,
  method: "cod",
};
const ORDER = { number: "AAR-2612-00042", payment: { method: "cod" } } as never;
const PREPAID_ORDER = { number: "AAR-2612-00042", payment: { method: "prepaid" } } as never;
const HANDOFF = {
  gatewayOrderId: "order_abc",
  amountPaise: 77_400,
  keyId: "rzp_test_x",
  number: "AAR-2612-00042",
};
const ONLINE = () => viewOf({ payment: { ...viewOf().payment, onlineEnabled: true } });

function review(view = viewOf(), state = STATE, rxNeeded = true) {
  const props = { onPlaced: vi.fn(), onRefused: vi.fn(), onChange: vi.fn() };
  const r = render(<ReviewStep view={view} state={state} rxNeeded={rxNeeded} {...props} />);
  const text = () => r.container.textContent!.replace(/\s+/g, " ");
  return { ...props, ...r, text };
}
const placeBtn = () =>
  screen.getByRole("button", { name: /Place order|Placing your order|Opening Razorpay/ });
const sentKey = (call = 0) => place.mock.calls[call]![0].idempotencyKey;

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
});

describe("ReviewStep", () => {
  it("lists the three choices with Change, the total, Place order and the pharmacist note", async () => {
    const { onChange, text } = review();
    const rows = [...document.querySelectorAll("dl.review .review-row dt")].map(
      (d) => d.textContent,
    );
    expect(rows).toEqual(["Deliver to", "Prescription", "Payment"]);
    expect(document.querySelector('dd[data-rv="addr"]')?.textContent).toBe(
      `${ADDR.name}, ${ADDR.line1}, ${ADDR.city} ${ADDR.pincode}`,
    );
    expect(document.querySelector('dd[data-rv="rx"]')?.textContent).toContain(APPROVED.patientName);
    expect(document.querySelector('dd[data-rv="pay"]')?.textContent).toBe("Cash on delivery");
    expect(text()).toContain("Total payable Inclusive of all taxes · free delivery₹774");
    expect(text()).toContain(
      "We confirm your order once a pharmacist has checked your prescription against this order.",
    );
    // Online payments are off: no refund promise.
    expect(text()).not.toMatch(/refund/i);
    await userEvent.click(screen.getByRole("button", { name: "Change prescription" }));
    expect(onChange).toHaveBeenCalledWith(2);
    expect(findClaims(text())).toEqual([]);
    expect(document.querySelector("output, [aria-live], [role=status], [role=alert]")).toBeNull();
  });

  it("adds the refund sentence only while online payments are on", () => {
    const { text } = review(viewOf({ payment: { ...viewOf().payment, onlineEnabled: true } }));
    expect(text()).toContain(
      "against this order. If it can’t be approved, we cancel the order and refund anything you paid.",
    );
  });

  it("with no prescription needed says so, offers no Change for it, and names no pharmacist check", () => {
    const { text } = review(
      viewOf({ rx: { needed: false, saved: [], past: [] } }),
      { ...STATE, rxId: null },
      false,
    );
    expect(document.querySelector('dd[data-rv="rx"]')?.textContent).toBe("No prescription needed");
    expect(screen.queryByRole("button", { name: "Change prescription" })).toBeNull();
    expect(text()).not.toContain("pharmacist");
  });

  it("sends the choices, the cart's rev and the payable it shows, with a stored idempotency key", async () => {
    place.mockResolvedValue({ ok: true, order: ORDER, payment: null, replay: false });
    const { onPlaced } = review();
    await userEvent.click(placeBtn());
    expect(place).toHaveBeenCalledWith({
      idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
      cartRev: 3,
      expectedPayablePaise: cartTotals(LINES).payablePaise,
      addressId: ADDR.id,
      rxId: APPROVED.id,
      method: "cod",
    });
    expect(JSON.parse(sessionStorage.getItem(CHECKOUT_KEY)!)).toEqual({
      cartRev: 3,
      key: sentKey(),
    });
    expect(onPlaced).toHaveBeenCalledWith({ order: ORDER });
  });

  it("sends no prescription when none is needed", async () => {
    place.mockResolvedValue({ ok: true, order: ORDER, payment: null, replay: false });
    review(viewOf({ rx: { needed: false, saved: [], past: [] } }), { ...STATE, rxId: null }, false);
    await userEvent.click(placeBtn());
    expect(place.mock.calls[0]![0].rxId).toBeNull();
  });

  it("two quick presses place once", async () => {
    let settle: (v: Awaited<ReturnType<typeof placeOrder>>) => void = () => {};
    place.mockReturnValue(new Promise((r) => (settle = r)));
    review();
    const b = placeBtn();
    await userEvent.click(b);
    await userEvent.click(b);
    expect(place).toHaveBeenCalledTimes(1);
    expect(b.getAttribute("aria-busy")).toBe("true");
    expect(b.textContent).toContain("Placing your order…");
    await act(async () => settle({ ok: true, order: ORDER, payment: null, replay: false }));
  });

  it("a reload with the same cart rev replays the stored key; a new rev gets a new key", async () => {
    place.mockResolvedValue({ ok: false, error: "network" });
    const first = review();
    await userEvent.click(placeBtn());
    first.unmount();
    review();
    await userEvent.click(placeBtn());
    expect(sentKey(1)).toBe(sentKey(0));
    review(viewOf({ cartRev: 4 }));
    await userEvent.click(screen.getAllByRole("button", { name: "Place order" }).at(-1)!);
    expect(sentKey(2)).not.toBe(sentKey(0));
  });

  it("a changed price shows the new total, hands the fresh cart over, and keeps Place order usable", async () => {
    const lines = [pricedLine(2, { mrpPaise: 50_000 })];
    const cart = { lines, totals: cartTotals(lines), removed: [] };
    place.mockResolvedValue({ ok: false, error: "price_changed", cart, cartRev: 5 });
    const { onRefused } = review();
    await userEvent.click(placeBtn());
    const note = await screen.findByText(
      `The total changed to ₹${(cart.totals.payablePaise / 100).toLocaleString("en-IN")} because a price was updated. Check it and place the order again.`,
    );
    expect(onRefused).toHaveBeenCalledWith({ kind: "price_changed", cart, cartRev: 5 });
    await waitFor(() => expect(document.activeElement).toBe(note.closest("p")));
    expect(placeBtn().getAttribute("aria-busy")).toBeNull();
  });

  it.each([
    "cart_changed",
    "cart_empty",
    "address_not_found",
    "cod_limit",
    "online_payments_disabled",
  ])("%s asks the page to read the checkout again", async (error) => {
    place.mockResolvedValue({ ok: false, error });
    const { onRefused } = review();
    await userEvent.click(placeBtn());
    expect(onRefused).toHaveBeenCalledWith({ kind: "reload" });
  });

  it.each(["rx_required", "rx_not_found", "rx_rejected", "rx_expired"])(
    "%s sends the customer back to the prescription step",
    async (error) => {
      place.mockResolvedValue({ ok: false, error });
      const { onRefused } = review();
      await userEvent.click(placeBtn());
      expect(onRefused).toHaveBeenCalledWith({ kind: "rx" });
    },
  );

  it("never sends a prescription the current list no longer offers", async () => {
    const { onRefused } = review(viewOf({ rx: { needed: true, saved: [], past: [] } }));
    await userEvent.click(placeBtn());
    expect(place).not.toHaveBeenCalled();
    expect(onRefused).toHaveBeenCalledWith({ kind: "rx" });
  });

  it.each([
    ["network", "We couldn’t place your order. Check your connection and try again."],
    ["gateway_unavailable", "We couldn’t start the payment just now. Try again in a minute."],
    ["rate_limited", "You’ve tried to place an order too many times. Try again in an hour."],
  ])("%s says so in a focused note and lets the customer try again", async (error, words) => {
    place.mockResolvedValue({ ok: false, error });
    review();
    await userEvent.click(placeBtn());
    const note = await screen.findByText(words);
    await waitFor(() => expect(document.activeElement).toBe(note.closest("p")));
    place.mockResolvedValue({ ok: true, order: ORDER, payment: null, replay: true });
    await userEvent.click(placeBtn());
    expect(sentKey(1)).toBe(sentKey(0));
  });

  it("signed out: says so with a real sign-in link back to the checkout", async () => {
    place.mockResolvedValue({ ok: false, error: "unauthenticated" });
    review();
    await userEvent.click(placeBtn());
    expect(
      await screen.findByText("You’re signed out. Sign in again, then place the order."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toBe(
      "/login?next=%2Fcheckout",
    );
  });

  it("says Opening Razorpay while a prepaid order is placed", async () => {
    place.mockReturnValue(new Promise(() => {}));
    review(ONLINE(), {
      ...STATE,
      method: "prepaid",
    });
    await userEvent.click(placeBtn());
    expect(screen.getByRole("button", { name: /Opening Razorpay…/ })).toBeInTheDocument();
  });

  describe("after the order is placed (one hand-off, never twice)", () => {
    it("COD: hands the order to the page once and stays locked, so another press places nothing", async () => {
      place.mockResolvedValue({ ok: true, order: ORDER, payment: null, replay: false });
      const { onPlaced, rerender } = review();
      await userEvent.click(placeBtn());
      expect(onPlaced).toHaveBeenCalledTimes(1);
      rerender(
        <ReviewStep
          view={viewOf()}
          state={STATE}
          rxNeeded
          onPlaced={onPlaced}
          onRefused={vi.fn()}
          onChange={vi.fn()}
        />,
      );
      await userEvent.click(placeBtn());
      expect(place).toHaveBeenCalledTimes(1);
      expect(onPlaced).toHaveBeenCalledTimes(1);
      expect(placeBtn().getAttribute("aria-busy")).toBe("true");
    });

    it("prepaid: opens the payment once with the server's handoff, even on double presses and a re-render", async () => {
      place.mockResolvedValue({ ok: true, order: PREPAID_ORDER, payment: HANDOFF, replay: false });
      pay.mockReturnValue(new Promise(() => {}));
      const props = { onPlaced: vi.fn(), onRefused: vi.fn(), onChange: vi.fn() };
      const state = { ...STATE, method: "prepaid" as const };
      const r = render(<ReviewStep view={ONLINE()} state={state} rxNeeded {...props} />);
      const b = screen.getByRole("button", { name: /Place order|Opening Razorpay/ });
      await userEvent.click(b);
      await userEvent.click(b);
      r.rerender(<ReviewStep view={ONLINE()} state={state} rxNeeded {...props} />);
      await userEvent.click(b);
      expect(place).toHaveBeenCalledTimes(1);
      expect(pay).toHaveBeenCalledTimes(1);
      expect(pay).toHaveBeenCalledWith(HANDOFF, PREPAID_ORDER);
      expect(props.onPlaced).not.toHaveBeenCalled();
      expect(b.getAttribute("aria-busy")).toBe("true");
    });

    it.each(["dismissed", "unconfirmed", "failed"] as const)(
      "prepaid, %s: says nothing here (no payment failed, no Pay now); payOnline lands on the order page",
      async (outcome) => {
        place.mockResolvedValue({ ok: true, order: PREPAID_ORDER, payment: HANDOFF, replay: false });
        pay.mockResolvedValue(outcome);
        const { text, onRefused } = review(ONLINE(), { ...STATE, method: "prepaid" });
        await userEvent.click(placeBtn());
        await waitFor(() => expect(pay).toHaveBeenCalledTimes(1));
        expect(text()).not.toMatch(/fail|pay now|couldn’t/i);
        expect(document.querySelector(".note")).toBeNull();
        expect(onRefused).not.toHaveBeenCalled();
        expect(placeBtn().getAttribute("aria-busy")).toBe("true");
      },
    );

    it("dismiss, then COD for the same cart: replays the first order and goes to its page, never a second order or payment", async () => {
      // First visit: a prepaid order, its Razorpay window closed (payOnline then left for the order page).
      place.mockResolvedValueOnce({ ok: true, order: PREPAID_ORDER, payment: HANDOFF, replay: false });
      pay.mockResolvedValue("dismissed");
      const first = review(ONLINE(), { ...STATE, method: "prepaid" });
      await userEvent.click(placeBtn());
      await waitFor(() => expect(pay).toHaveBeenCalledTimes(1));
      first.unmount();
      // Back on /checkout in the same tab; the cart (kept until payment) has the same rev. The
      // server replays the stored key's prepaid order with its handoff.
      place.mockResolvedValueOnce({ ok: true, order: PREPAID_ORDER, payment: HANDOFF, replay: true });
      const again = review(ONLINE(), { ...STATE, method: "cod" });
      await userEvent.click(placeBtn());
      expect(sentKey(1)).toBe(sentKey(0));
      expect(pay).toHaveBeenCalledTimes(1);
      expect(again.onPlaced).toHaveBeenCalledWith({ order: PREPAID_ORDER });
    });
  });
});
