import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import CheckoutRoute from "@/app/(checkout)/checkout/page";
import { cartTotals, prepaidTotals } from "@/server/catalogue/cart-totals";
import type { CheckoutView } from "@/server/orders/checkout";
import { addressView } from "../../../tests/helpers/address";
import { pricedLine } from "../../../tests/helpers/cart";
import { APPROVED } from "../../../tests/helpers/checkout-rx";
import { routerSpies } from "../../../tests/helpers/navigation-mocks";
import { cartStore } from "@/lib/cart/store";
import { getCheckout, placeOrder } from "./checkout-api";
import { payOnline } from "./pay-online";

vi.mock("./checkout-api", () => ({
  getCheckout: vi.fn(),
  addAddress: vi.fn(),
  placeOrder: vi.fn(),
}));
vi.mock("./pay-online", () => ({ payOnline: vi.fn() }));
const get = vi.mocked(getCheckout);
const place = vi.mocked(placeOrder);

const LINES = [pricedLine(2)];
const PRIYA = addressView({ id: "a".repeat(24) });
const NUMBER = "AAR-2612-00042";
const orderOf = (method: "cod" | "prepaid") =>
  ({ number: NUMBER, status: "placed", payment: { method } }) as never;
const viewOf = (over: Partial<CheckoutView> = {}): CheckoutView => ({
  cart: { lines: LINES, totals: cartTotals(LINES), removed: [] },
  cartRev: 3,
  addresses: [PRIYA],
  rx: { needed: false, saved: [], past: [] },
  payment: {
    onlineEnabled: true,
    codLimitPaise: 500_000,
    cod: { allowed: true, reason: null },
    prepaidTotals: prepaidTotals(cartTotals(LINES)),
  },
  keyId: "fake",
  ...over,
});
const step = (n: number) => document.querySelector<HTMLElement>(`.cstep[data-cstep="${n}"]`)!;
const click = (name: string) => userEvent.click(screen.getByRole("button", { name }));

/** Loads the page with `view` and walks to the review with `method` (no prescription needed). */
async function toReview(view: CheckoutView, method: "Pay online" | "Cash on delivery") {
  get.mockResolvedValue({ ok: true, view });
  render(<CheckoutRoute />);
  await screen.findByText("Total payable");
  await click("Deliver to this address");
  await waitFor(() => expect(document.activeElement?.id).toBe("s3-h"));
  await userEvent.click(screen.getByRole("radio", { name: new RegExp(method) }));
  await click("Continue to review");
  await waitFor(() => expect(document.activeElement?.id).toBe("s4-h"));
}

let signIn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  signIn = vi
    .spyOn(cartStore, "signIn")
    .mockResolvedValue({ trimmed: false, removed: [] } as never);
});

describe("payment and review in the page", () => {
  it("a chosen method is summarised with Change, and the review hides the steps before it", async () => {
    await toReview(viewOf(), "Cash on delivery");
    expect(document.querySelector(".co-steps")?.className).toContain("at-review");
    expect(
      [...document.querySelectorAll(".co-steps .cstep")].map((s) => s.getAttribute("data-cstep")),
    ).toEqual(["4"]);
    expect(document.querySelector('dd[data-rv="pay"]')?.textContent).toBe("Cash on delivery");
    await click("Change payment");
    await waitFor(() => expect(document.activeElement?.id).toBe("s3-h"));
    expect(
      (screen.getByRole("radio", { name: /Cash on delivery/ }) as HTMLInputElement).checked,
    ).toBe(true);
    await click("Continue to review");
    await click("Change delivery address");
    await waitFor(() => expect(document.activeElement?.id).toBe("s1-h"));
    expect(within(step(3)).getByRole("button", { name: "Change payment" })).toBeInTheDocument();
    expect(step(3).querySelector(".cstep-summary")?.textContent).toBe("Cash on delivery");
  });

  it("cash on delivery: placing refreshes the cart and opens the order page", async () => {
    place.mockResolvedValue({
      ok: true,
      order: orderOf("cod"),
      payment: null,
      replay: false,
    });
    await toReview(viewOf(), "Cash on delivery");
    await click("Place order");
    await waitFor(() => expect(routerSpies.push).toHaveBeenCalledWith(`/order/${NUMBER}`));
    expect(signIn).toHaveBeenCalled();
    expect(payOnline).not.toHaveBeenCalled();
  });

  it("online: placing hands the order to the gateway", async () => {
    const handoff = {
      gatewayOrderId: "order_fake_1",
      amountPaise: 77_400,
      keyId: "fake",
      number: NUMBER,
    };
    place.mockResolvedValue({
      ok: true,
      order: orderOf("prepaid"),
      payment: handoff,
      replay: false,
    });
    await toReview(viewOf(), "Pay online");
    await click("Place order");
    await waitFor(() => expect(payOnline).toHaveBeenCalledWith(handoff, orderOf("prepaid")));
    // The review step opens the gateway once; the page's own hand-off (cart refresh and the order
    // page) is not used for it, since payOnline navigates itself.
    expect(payOnline).toHaveBeenCalledTimes(1);
    expect(routerSpies.push).not.toHaveBeenCalled();
    expect(signIn).not.toHaveBeenCalled();
  });

  it("a replay of an unpaid online order after choosing cash on delivery opens the order page, not Razorpay", async () => {
    place.mockResolvedValue({
      ok: true,
      order: orderOf("prepaid"),
      payment: {
        gatewayOrderId: "order_fake_1",
        amountPaise: 77_400,
        keyId: "fake",
        number: NUMBER,
      },
      replay: true,
    });
    await toReview(viewOf(), "Cash on delivery");
    await click("Place order");
    await waitFor(() => expect(routerSpies.push).toHaveBeenCalledWith(`/order/${NUMBER}`));
    expect(payOnline).not.toHaveBeenCalled();
    expect(signIn).toHaveBeenCalled();
  });

  it("a changed price updates the summary's total and says so, before any re-read answers", async () => {
    const lines = [pricedLine(2, { mrpPaise: 50_000 })];
    const cart = { lines, totals: cartTotals(lines), removed: [] };
    place.mockResolvedValue({ ok: false, error: "price_changed", cart, cartRev: 4 });
    await toReview(viewOf(), "Cash on delivery");
    // The re-read never answers: only the refusal's own cart can have changed the summary.
    get.mockReturnValue(new Promise(() => {}));
    await click("Place order");
    await screen.findByText(/The total is/);
    const total = document.querySelector(".co-aside .sum-total")!;
    const old = cartTotals(LINES).payablePaise;
    expect(cart.totals.payablePaise).not.toBe(old);
    expect(total.textContent).toContain(
      `₹${(cart.totals.payablePaise / 100).toLocaleString("en-IN")}`,
    );
    expect(total.textContent).not.toContain(`₹${(old / 100).toLocaleString("en-IN")}`);
  });

  it("the summary, the review and the request all carry the total of the chosen method", async () => {
    // Two packs at Rs 854: Rs 1,708 in cash, Rs 1,537 online.
    place.mockResolvedValue({ ok: false, error: "network" });
    await toReview(viewOf(), "Pay online");
    const aside = document.querySelector(".co-aside")!;
    expect(aside.querySelector("[data-prepaid]")?.textContent).toContain("₹171");
    expect(aside.querySelector(".sum-total")!.textContent).toContain("₹1,537");
    expect(document.querySelector(".place-total")!.textContent).toContain("₹1,537");
    await click("Place order");
    expect(place.mock.lastCall![0]).toMatchObject({
      method: "prepaid",
      expectedPayablePaise: 153_700,
    });

    await click("Change payment");
    await userEvent.click(screen.getByRole("radio", { name: /Cash on delivery/ }));
    await click("Continue to review");
    expect(document.querySelector("[data-prepaid]")).toBeNull();
    expect(aside.querySelector(".sum-total")!.textContent).toContain("₹1,708");
    await click("Place order");
    expect(place.mock.lastCall![0]).toMatchObject({ method: "cod", expectedPayablePaise: 170_800 });
  });

  it("the summary follows the selected option before Continue, so one total is on screen", async () => {
    get.mockResolvedValue({ ok: true, view: viewOf() });
    render(<CheckoutRoute />);
    await screen.findByText("Total payable");
    const total = () => document.querySelector(".co-aside .sum-total")!.textContent;
    expect(total()).toContain("₹1,708");
    await click("Deliver to this address");
    const online = await screen.findByRole("radio", { name: /Pay online/ });
    expect((online as HTMLInputElement).checked).toBe(true);
    await waitFor(() => expect(total()).toContain("₹1,537"));
    await userEvent.click(screen.getByRole("radio", { name: /Cash on delivery/ }));
    expect(total()).toContain("₹1,708");
  });

  it("a changed price on an online order states and resends the server's online total", async () => {
    const lines = [pricedLine(2, { mrpPaise: 50_000 })];
    const cart = { lines, totals: cartTotals(lines), removed: [] };
    const online = prepaidTotals(cart.totals); // Rs 2,100 in cash, Rs 1,890 online
    place.mockResolvedValue({
      ok: false,
      error: "price_changed",
      cart,
      cartRev: 4,
      prepaidTotals: online,
    });
    await toReview(viewOf(), "Pay online");
    get.mockReturnValue(new Promise(() => {}));
    await click("Place order");
    const note = await screen.findByText(/The total is ₹1,890/);
    // Each price in the note is the pack's own; only the total has the online discount.
    expect(note.closest("p")).toHaveTextContent(
      "Sacuwin 100: Pack of 3 strips (42 tablets), ₹1,050",
    );
    expect(note.closest("p")).toHaveTextContent(
      "These pack prices are before the 10% off for paying online. The total includes it.",
    );
    expect(document.querySelector(".co-aside .sum-total")!.textContent).toContain("₹1,890");
    await click("Place order");
    expect(place.mock.lastCall![0]).toMatchObject({ cartRev: 4, expectedPayablePaise: 189_000 });
  });

  it("a prescription refused at placing goes back to step 2 with the reason, focused", async () => {
    const view = viewOf({ rx: { needed: true, saved: [APPROVED], past: [] } });
    get.mockResolvedValue({ ok: true, view });
    render(<CheckoutRoute />);
    await screen.findByText("Total payable");
    await click("Deliver to this address");
    await click("Use this prescription");
    await click("Continue to review");
    place.mockResolvedValue({ ok: false, error: "rx_expired" });
    await click("Place order");
    const note = await screen.findByText(
      "The prescription you chose can’t be used for this order. Choose another or upload a new one.",
    );
    await waitFor(() => expect(document.activeElement).toBe(note.closest("p")));
    expect(document.querySelector(".cstep.is-current")?.getAttribute("data-cstep")).toBe("2");
  });

  it("changing the address after a refused prescription clears the refusal's note", async () => {
    const other = addressView({ id: "b".repeat(24), name: "Rakesh Sharma", isDefault: false });
    const view = viewOf({
      addresses: [PRIYA, other],
      rx: { needed: true, saved: [APPROVED], past: [] },
    });
    get.mockResolvedValue({ ok: true, view });
    render(<CheckoutRoute />);
    await screen.findByText("Total payable");
    await click("Deliver to this address");
    await click("Use this prescription");
    await click("Continue to review");
    place.mockResolvedValue({ ok: false, error: "rx_expired" });
    await click("Place order");
    const note =
      "The prescription you chose can’t be used for this order. Choose another or upload a new one.";
    await screen.findByText(note);
    await click("Change delivery address");
    await waitFor(() => expect(document.activeElement?.id).toBe("s1-h"));
    await userEvent.click(within(step(1)).getByRole("radio", { name: /Rakesh Sharma/ }));
    await click("Deliver to this address");
    await waitFor(() => expect(document.activeElement?.id).toBe("s2-h"));
    expect(screen.queryByText(note)).toBeNull();
  });

  it("says when a medicine was dropped from the cart because it is no longer sold", async () => {
    get.mockResolvedValue({
      ok: true,
      view: viewOf({ cart: { lines: LINES, totals: cartTotals(LINES), removed: ["old-pack"] } }),
    });
    render(<CheckoutRoute />);
    expect(
      await screen.findByText("A medicine in your cart is no longer available, so it was removed."),
    ).toBeInTheDocument();
  });

  it("over the COD limit with online payments off, the payment step says so and goes no further", async () => {
    const lines = [pricedLine(10, { mrpPaise: 61_000 })];
    get.mockResolvedValue({
      ok: true,
      view: viewOf({
        cart: { lines, totals: cartTotals(lines), removed: [] },
        payment: {
          onlineEnabled: false,
          codLimitPaise: 500_000,
          prepaidTotals: prepaidTotals(cartTotals(lines)),
          cod: { allowed: false, reason: "over_limit" },
        },
        keyId: null,
      }),
    });
    render(<CheckoutRoute />);
    await screen.findByText("Total payable");
    await click("Deliver to this address");
    await waitFor(() => expect(document.activeElement?.id).toBe("s3-h"));
    expect(step(3).textContent).toContain("remove some packs to place it");
    expect(screen.queryByRole("button", { name: "Continue to review" })).toBeNull();
  });
});
