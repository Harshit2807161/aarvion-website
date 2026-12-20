import { act, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cartTotals } from "@/server/catalogue/cart-totals";
import type { CheckoutView } from "@/server/orders/checkout";
import type { OrderView } from "@/server/orders/view";
import { addressView } from "../../../tests/helpers/address";
import { pricedLine } from "../../../tests/helpers/cart";
import { APPROVED } from "../../../tests/helpers/checkout-rx";
import { findClaims } from "../../../tests/helpers/claims";
import { placeOrder } from "./checkout-api";
import { CheckoutFlow, useCheckoutFlow } from "./checkout-flow";
import { payOnline } from "./pay-online";
import { CHECKOUT_KEY } from "./checkout-key";
import { ReviewStep } from "./review-step";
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
  payment: {
    onlineEnabled: false,
    codLimitPaise: 500_000,
    cod: { allowed: true, reason: null },
    prepaidTotals: null,
  },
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
/** An order as the server answers it; only the fields the step reads, typed so drift fails. */
const orderOf = (
  method: OrderView["payment"]["method"],
  status: OrderView["status"] = method === "cod" ? "placed" : "pending_payment",
  number = "AAR-2612-00042",
): OrderView =>
  ({ number, status, payment: { method, status: "pending", codCollected: false } }) satisfies Pick<
    OrderView,
    "number" | "status" | "payment"
  > as unknown as OrderView;
const ORDER = orderOf("cod");
const PREPAID_ORDER = orderOf("prepaid");
const HANDOFF = {
  gatewayOrderId: "order_abc",
  amountPaise: 77_400,
  keyId: "rzp_test_x",
  number: "AAR-2612-00042",
};
const ONLINE = () => viewOf({ payment: { ...viewOf().payment, onlineEnabled: true } });

type Props = Parameters<typeof ReviewStep>[0];
/** The step inside the page's `CheckoutFlow`, which holds the placement lock. */
function review(view = viewOf(), state = STATE, rxNeeded = true) {
  const props = { onPlaced: vi.fn(), onRefused: vi.fn(), onChange: vi.fn() };
  const el = (p: Partial<Props> = {}) => (
    <ReviewStep view={view} state={state} rxNeeded={rxNeeded} {...props} {...p} />
  );
  const r = render(<CheckoutFlow initialState={state}>{el()}</CheckoutFlow>);
  const text = () => r.container.textContent!.replace(/\s+/g, " ");
  const rerender = (p: Partial<Props> = {}) =>
    r.rerender(<CheckoutFlow initialState={state}>{el(p)}</CheckoutFlow>);
  return { ...props, ...r, rerender, text };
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
    expect(text()).toContain("Total payable Inclusive of all taxes · free delivery₹1,708");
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
      expectedPacks: LINES.map((l) => l.packLabel),
      addressId: ADDR.id,
      rxId: APPROVED.id,
      method: "cod",
    });
    expect(JSON.parse(sessionStorage.getItem(CHECKOUT_KEY)!)).toEqual({
      cartRev: 3,
      keys: { [`${ADDR.id}|${APPROVED.id}|cod`]: sentKey() },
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
      /^A price or a pack was updated, so nothing has been ordered yet\. The total is ₹2,100\./,
    );
    expect(onRefused).toHaveBeenCalledWith({
      kind: "price_changed",
      cart,
      cartRev: 5,
      prepaidTotals: null,
    });
    await waitFor(() => expect(document.activeElement).toBe(note.closest("p")));
    expect(placeBtn().getAttribute("aria-busy")).toBeNull();
    expect(note.closest("p")).toHaveTextContent(
      "Sacuwin 100: Pack of 3 strips (42 tablets), ₹1,050 a pack.",
    );
  });

  it("a corrected pack at the same price names the pack now, and only the line that changed", async () => {
    const other = pricedLine(1, { slug: "hyloage", name: "Hyloage", packLabel: "10 ml" });
    const was = [...LINES, other];
    const lines = [pricedLine(2, { packLabel: "Strip of 10 tablets" }), other];
    const cart = { lines, totals: cartTotals(lines), removed: [] };
    expect(cart.totals.payablePaise).toBe(cartTotals(was).payablePaise);
    place.mockResolvedValue({ ok: false, error: "price_changed", cart, cartRev: 5 });
    review(viewOf({ cart: { lines: was, totals: cartTotals(was), removed: [] } }));
    await userEvent.click(placeBtn());
    const note = (await screen.findByText(/nothing has been ordered yet/)).closest("p")!;
    expect(note).toHaveTextContent("Sacuwin 100: Pack of 3 strips (30 tablets), ₹854 a pack.");
    expect(note).not.toHaveTextContent("Hyloage");
    expect(note).not.toHaveTextContent("paying online"); // cash on delivery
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

  it("earlier_order_paid says the earlier order went through and links to it, without reloading", async () => {
    place.mockResolvedValue({
      ok: false,
      error: "earlier_order_paid",
      orderNumber: "AAR-2026-00041",
    });
    const { onRefused } = review();
    await userEvent.click(placeBtn());
    const note = await screen.findByText(/Your earlier order for this cart has just been paid/);
    const link = screen.getByRole("link", { name: "See order AAR-2026-00041" });
    expect(link).toHaveAttribute("href", "/order/AAR-2026-00041");
    expect(note.closest("p")).toContainElement(link);
    expect(onRefused).not.toHaveBeenCalled();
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
      rerender();
      await userEvent.click(placeBtn());
      expect(place).toHaveBeenCalledTimes(1);
      expect(onPlaced).toHaveBeenCalledTimes(1);
      expect(placeBtn().getAttribute("aria-busy")).toBe("true");
    });

    it("prepaid: opens the payment once with the server's handoff, even on double presses and a re-render", async () => {
      place.mockResolvedValue({ ok: true, order: PREPAID_ORDER, payment: HANDOFF, replay: false });
      pay.mockReturnValue(new Promise(() => {}));
      const r = review(ONLINE(), { ...STATE, method: "prepaid" });
      await userEvent.click(placeBtn());
      await userEvent.click(placeBtn());
      r.rerender();
      await userEvent.click(placeBtn());
      expect(place).toHaveBeenCalledTimes(1);
      expect(pay).toHaveBeenCalledTimes(1);
      expect(pay).toHaveBeenCalledWith(HANDOFF, PREPAID_ORDER);
      expect(r.onPlaced).not.toHaveBeenCalled();
      expect(placeBtn().getAttribute("aria-busy")).toBe("true");
    });

    it.each(["dismissed", "unconfirmed", "failed"] as const)(
      "prepaid, %s: says nothing here (no payment failed, no Pay now); payOnline lands on the order page",
      async (outcome) => {
        place.mockResolvedValue({
          ok: true,
          order: PREPAID_ORDER,
          payment: HANDOFF,
          replay: false,
        });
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

    it("a payOnline that rejects goes to the order page instead of leaving the step stuck", async () => {
      place.mockResolvedValue({ ok: true, order: PREPAID_ORDER, payment: HANDOFF, replay: false });
      pay.mockRejectedValue(new Error("Razorpay threw"));
      const { onPlaced } = review(ONLINE(), { ...STATE, method: "prepaid" });
      await userEvent.click(placeBtn());
      await waitFor(() => expect(onPlaced).toHaveBeenCalledWith({ order: PREPAID_ORDER }));
    });
  });

  it("a throw while placing releases the lock and shows the generic note", async () => {
    place.mockRejectedValueOnce(new Error("boom"));
    review();
    await userEvent.click(placeBtn());
    expect(
      await screen.findByText("We couldn’t place your order. Check your connection and try again."),
    ).toBeInTheDocument();
    expect(placeBtn().getAttribute("aria-busy")).toBeNull();
    expect(screen.getByRole("button", { name: "Change payment" })).not.toBeDisabled();
  });

  it("a payOnline that throws synchronously still goes to the order page", async () => {
    place.mockResolvedValue({ ok: true, order: PREPAID_ORDER, payment: HANDOFF, replay: false });
    pay.mockImplementation(() => {
      throw new Error("sync");
    });
    const { onPlaced } = review(ONLINE(), { ...STATE, method: "prepaid" });
    await userEvent.click(placeBtn());
    await waitFor(() => expect(onPlaced).toHaveBeenCalledWith({ order: PREPAID_ORDER }));
  });

  describe("the placement lock lives in the flow, so it outlives the step", () => {
    const READ = { rxNeeded: true, addressIds: [ADDR.id], rxIds: [APPROVED.id] };
    const reportNow: { current: (prepaid: boolean) => void } = { current: () => {} };
    const props = { onPlaced: vi.fn(), onRefused: vi.fn() };
    /** The page's shape: the review only at step 4 (else a Continue), loaded with a read. */
    function Page({ shown = true }: { shown?: boolean }) {
      const { state, send, report } = useCheckoutFlow();
      useEffect(() => {
        reportNow.current = (prepaid) => report({ ...READ, methods: { cod: true, prepaid } });
        report({ ...READ, methods: { cod: true, prepaid: true } });
      }, [report]);
      if (!shown) return null;
      return state.step === 4 ? (
        <ReviewStep
          view={ONLINE()}
          state={state}
          rxNeeded
          {...props}
          onChange={(step) => send({ type: "goto", step })}
        />
      ) : (
        <button type="button" onClick={() => send({ type: "next" })}>
          Continue
        </button>
      );
    }
    const tree = (shown = true) => (
      <CheckoutFlow initialState={{ ...STATE, method: "prepaid" }}>
        <Page shown={shown} />
      </CheckoutFlow>
    );
    /** A pending `placeOrder` and its settle, which hands back a new prepaid order. */
    const pending = () => {
      let settle: (v: Awaited<ReturnType<typeof placeOrder>>) => void = () => {};
      place.mockReturnValue(new Promise((r) => (settle = r)));
      pay.mockReturnValue(new Promise(() => {}));
      return () =>
        act(async () =>
          settle({ ok: true, order: PREPAID_ORDER, payment: HANDOFF, replay: false }),
        );
    };

    it("Change is disabled while placing; Change, Continue, Place during a pending place: one place, one payOnline", async () => {
      const settle = pending();
      render(tree());
      await userEvent.click(placeBtn());
      const change = screen.getByRole("button", { name: "Change payment" });
      expect(change).toBeDisabled();
      await userEvent.click(change);
      expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
      await userEvent.click(placeBtn());
      await settle();
      expect(place).toHaveBeenCalledTimes(1);
      expect(pay).toHaveBeenCalledTimes(1);
      // Handed off: Change stays disabled and Place stays busy.
      expect(screen.getByRole("button", { name: "Change payment" })).toBeDisabled();
      expect(placeBtn().getAttribute("aria-busy")).toBe("true");
    });

    it("a step that unmounts and mounts again while placing keeps the lock: one place, one payOnline", async () => {
      const settle = pending();
      const r = render(tree());
      await userEvent.click(placeBtn());
      r.rerender(tree(false));
      r.rerender(tree());
      expect(placeBtn().getAttribute("aria-busy")).toBe("true");
      await userEvent.click(placeBtn());
      await settle();
      expect(place).toHaveBeenCalledTimes(1);
      expect(pay).toHaveBeenCalledTimes(1);
    });

    it("a reply that arrives while the customer is on another step never opens Razorpay; it goes to the order page", async () => {
      const settle = pending();
      render(tree());
      await userEvent.click(placeBtn());
      // A re-read during the placement (online payments switched off) sends the flow to step 3.
      act(() => reportNow.current(false));
      expect(screen.getByRole("button", { name: "Continue" })).toBeInTheDocument();
      await settle();
      expect(pay).not.toHaveBeenCalled();
      expect(props.onPlaced).toHaveBeenCalledWith({ order: PREPAID_ORDER });
    });
  });

  describe("the idempotency key follows the choices (cart rev, address, prescription, method)", () => {
    const OTHER_ADDR = addressView({ id: "b".repeat(24) });
    const OTHER_RX = { ...APPROVED, id: "c".repeat(24) };
    const both = viewOf({
      addresses: [ADDR, OTHER_ADDR],
      rx: { needed: true, saved: [APPROVED, OTHER_RX], past: [] },
      payment: { ...viewOf().payment, onlineEnabled: true },
    });

    it.each([
      ["address", { addressId: OTHER_ADDR.id }],
      ["prescription", { rxId: OTHER_RX.id }],
      ["method", { method: "prepaid" as const }],
    ])(
      "a changed %s gets a new key; going back to the first choices reuses the first key",
      async (_n, change) => {
        place.mockResolvedValue({ ok: false, error: "network" });
        const a = review(both);
        await userEvent.click(placeBtn());
        a.unmount();
        const b = review(both, { ...STATE, ...change });
        await userEvent.click(placeBtn());
        b.unmount();
        review(both);
        await userEvent.click(placeBtn());
        expect(sentKey(1)).not.toBe(sentKey(0));
        expect(sentKey(2)).toBe(sentKey(0));
      },
    );

    it("an identical retry sends the same key", async () => {
      place.mockResolvedValue({ ok: false, error: "network" });
      review(both);
      await userEvent.click(placeBtn());
      await userEvent.click(placeBtn());
      expect(sentKey(1)).toBe(sentKey(0));
    });

    it("dismiss, then COD for the same cart: a new key and a new COD order, and no second payment", async () => {
      place.mockResolvedValueOnce({
        ok: true,
        order: PREPAID_ORDER,
        payment: HANDOFF,
        replay: false,
      });
      pay.mockResolvedValue("dismissed");
      const first = review(both, { ...STATE, method: "prepaid" });
      await userEvent.click(placeBtn());
      await waitFor(() => expect(pay).toHaveBeenCalledTimes(1));
      first.unmount();
      const cod = orderOf("cod", "placed", "AAR-2612-00043");
      place.mockResolvedValueOnce({ ok: true, order: cod, payment: null, replay: false });
      const again = review(both, { ...STATE, method: "cod" });
      await userEvent.click(placeBtn());
      expect(sentKey(1)).not.toBe(sentKey(0));
      expect(pay).toHaveBeenCalledTimes(1);
      expect(again.onPlaced).toHaveBeenCalledWith({ order: cod });
    });

    it("a replayed order that was cancelled drops the key and places once more with a fresh one", async () => {
      const cancelled = orderOf("cod", "cancelled");
      const fresh = orderOf("cod", "placed", "AAR-2612-00043");
      place
        .mockResolvedValueOnce({ ok: true, order: cancelled, payment: null, replay: true })
        .mockResolvedValueOnce({ ok: true, order: fresh, payment: null, replay: false });
      const { onPlaced } = review();
      await userEvent.click(placeBtn());
      await waitFor(() => expect(onPlaced).toHaveBeenCalledWith({ order: fresh }));
      expect(place).toHaveBeenCalledTimes(2);
      expect(sentKey(1)).not.toBe(sentKey(0));
      expect(JSON.stringify(sessionStorage.getItem(CHECKOUT_KEY))).toContain(sentKey(1));
      expect(JSON.stringify(sessionStorage.getItem(CHECKOUT_KEY))).not.toContain(sentKey(0));
    });

    it("places once more only once: a second cancelled replay goes to the order page, no loop", async () => {
      const cancelled = orderOf("cod", "cancelled");
      place.mockResolvedValue({ ok: true, order: cancelled, payment: null, replay: true });
      const { onPlaced } = review();
      await userEvent.click(placeBtn());
      await waitFor(() => expect(onPlaced).toHaveBeenCalledWith({ order: cancelled }));
      expect(place).toHaveBeenCalledTimes(2);
    });
  });
});
