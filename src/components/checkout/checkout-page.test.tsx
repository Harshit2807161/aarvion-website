import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import CheckoutRoute, { metadata } from "@/app/(checkout)/checkout/page";
import { ROUTES } from "@/config/routes";
import type { CheckoutView } from "@/server/orders/checkout";
import { cartTotals } from "@/server/catalogue/cart-totals";
import { findClaims } from "../../../tests/helpers/claims";
import { pricedLine } from "../../../tests/helpers/cart";
import { addressView } from "../../../tests/helpers/address";
import { addAddress, getCheckout } from "./checkout-api";

vi.mock("./checkout-api", () => ({ getCheckout: vi.fn(), addAddress: vi.fn() }));
const get = vi.mocked(getCheckout);
const add = vi.mocked(addAddress);

const LINES = [pricedLine(2), pricedLine(1, { slug: "win2age", name: "Win2Age", mrpPaise: 30000 })];
const viewOf = (over: Partial<CheckoutView> = {}): CheckoutView => ({
  cart: { lines: LINES, totals: cartTotals(LINES), removed: [] },
  cartRev: 3,
  addresses: [],
  rx: { needed: true, saved: [], past: [] },
  payment: { onlineEnabled: false, codLimitPaise: 500_000, cod: { allowed: true, reason: null } },
  keyId: null,
  ...over,
});
const loaded = (v: CheckoutView = viewOf()) => get.mockResolvedValue({ ok: true, view: v });
const page = () => render(<CheckoutRoute />);
const text = () => document.body.textContent!.replace(/\s+/g, " ");

beforeEach(() => {
  vi.resetAllMocks();
});

describe("/checkout page shell", () => {
  it("is noindex and titled Checkout", () => {
    expect(metadata).toEqual({ title: "Checkout", robots: { index: false } });
  });

  it("has the band: Back to cart, the h1 and the four-step rail, before any data arrives", () => {
    get.mockReturnValue(new Promise(() => {}));
    page();
    const back = screen.getByRole("link", { name: "Back to cart" });
    expect(back.getAttribute("href")).toBe(ROUTES.cart);
    expect(screen.getByRole("heading", { level: 1, name: "Checkout" })).toBeInTheDocument();
    const labels = [...document.querySelectorAll("ol.prog .prog-label")].map((e) => e.textContent);
    expect(labels).toEqual(["Address", "Prescription", "Payment", "Review"]);
    expect(document.querySelector("ol.prog")?.getAttribute("aria-label")).toBe("Checkout steps");
    expect(document.querySelector(".prog-item.is-current")?.getAttribute("data-prog")).toBe("1");
    expect(screen.getByText("Loading your checkout…")).toBeInTheDocument();
  });

  it("locks every rail button until the steps can be used: no tab stop that does nothing", () => {
    get.mockReturnValue(new Promise(() => {}));
    page();
    const buttons = [...document.querySelectorAll<HTMLButtonElement>(".prog [data-goto]")];
    expect(buttons.map((b) => b.disabled)).toEqual([true, true, true, true]);
  });
});

describe("CheckoutPage", () => {
  it("signed out: Sign in is a real link to /login that returns to /checkout", async () => {
    get.mockResolvedValue({ ok: false, error: "unauthenticated" });
    page();
    const link = await screen.findByRole("link", { name: "Sign in" });
    expect(link.getAttribute("href")).toBe("/login?next=%2Fcheckout");
    expect(document.querySelector(".co-grid")).toBeNull();
  });

  it("an empty cart: the empty state with a link to the cart", async () => {
    loaded(viewOf({ cart: { lines: [], totals: cartTotals([]), removed: [] } }));
    page();
    expect(await screen.findByRole("heading", { name: "Your cart is empty" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to your cart" }).getAttribute("href")).toBe(
      ROUTES.cart,
    );
    expect(document.querySelector(".co-grid")).toBeNull();
  });

  it("a failed load says so and retries", async () => {
    get.mockResolvedValueOnce({ ok: false, error: "network" });
    page();
    expect(await screen.findByText(/couldn’t load your checkout/)).toBeInTheDocument();
    loaded();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Total payable")).toBeInTheDocument();
  });

  it("with a view: the four steps beside the order summary", async () => {
    loaded();
    page();
    await screen.findByText("Total payable");
    const heads = [...document.querySelectorAll(".co-steps h2")].map((h) => h.textContent);
    expect(heads).toEqual(["Delivery address", "Prescription", "Payment", "Review and place order"]);
    expect(document.querySelectorAll(".co-steps h2[tabindex='-1']")).toHaveLength(4);
    expect(document.querySelector(".cstep.is-current")?.getAttribute("data-cstep")).toBe("1");
    expect(document.querySelectorAll(".co-steps section[aria-labelledby]")).toHaveLength(0);
    expect(document.querySelector(".co-grid .co-aside details.co-sum")).not.toBeNull();
  });

  it("says nothing of online payment, UPI or cards while online payments are off", async () => {
    loaded();
    page();
    await screen.findByText("Total payable");
    expect(text()).not.toMatch(/online|UPI|card|netbanking/i);
  });

  it("makes no claims", async () => {
    loaded();
    page();
    await screen.findByText("Total payable");
    expect(findClaims(text())).toEqual([]);
  });

  it("adds no live region of its own", async () => {
    loaded();
    const { container } = page();
    await screen.findByText("Total payable");
    expect(container.querySelector("[aria-live], [role=status], [role=alert]")).toBeNull();
  });
});

describe("the address step in the page", () => {
  const PRIYA = addressView({ id: "a1" });
  const deliver = () => userEvent.click(screen.getByRole("button", { name: "Deliver to this address" }));

  it("step 1 shows the saved addresses with the default checked; the other steps have no body yet", async () => {
    loaded(viewOf({ addresses: [PRIYA, addressView({ id: "a2", name: "Rakesh Sharma", isDefault: false })] }));
    page();
    await screen.findByText("Total payable");
    expect(screen.getAllByRole("radio").map((r) => (r as HTMLInputElement).checked)).toEqual([true, false]);
    expect(document.querySelectorAll(".cstep:not(.is-current) .cstep-body")).toHaveLength(0);
  });

  it("with no saved address the form is open on step 1", async () => {
    loaded();
    page();
    await screen.findByText("Total payable");
    expect(document.querySelector('.cstep[data-cstep="1"] form#co-form')).not.toBeNull();
  });

  it("Deliver to this address completes step 1: it is summarised, can be changed, and step 2 takes focus", async () => {
    loaded(viewOf({ addresses: [PRIYA] }));
    page();
    await screen.findByText("Total payable");
    await deliver();
    await waitFor(() => expect(document.activeElement?.id).toBe("s2-h"));
    const one = document.querySelector('.cstep[data-cstep="1"]')!;
    expect(one.className).toContain("is-done");
    expect(one.querySelector(".cstep-summary")?.textContent).toBe(
      "Priya Sharma, Flat 302, Sunrise Apartments, New Delhi 110075",
    );
    expect(one.querySelector(".cstep-body")).toBeNull();
    await userEvent.click(within(one as HTMLElement).getByRole("button", { name: "Change delivery address" }));
    await waitFor(() => expect(document.activeElement?.id).toBe("s1-h"));
    expect(screen.getByRole("radio", { name: /Priya Sharma/ })).toBeChecked();
    expect(one.querySelector(".cstep-summary")).toBeNull();
  });

  it("a saved address joins the list the step keeps and is the one delivered to", async () => {
    const created = addressView({ id: "n1", name: "Asha Verma", isDefault: false, line1: "B-12, Green Park" });
    loaded();
    add.mockResolvedValue({ ok: true, address: created, addresses: [created] });
    page();
    await screen.findByText("Total payable");
    for (const [label, value] of [
      ["Full name", "Asha Verma"],
      ["Mobile number", "9876543210"],
      ["Flat, house no., building", "B-12, Green Park"],
      ["Area, street, sector", "Near the market"],
      ["Pincode", "110075"],
      ["City or town", "New Delhi"],
    ]) {
      await userEvent.type(screen.getByLabelText(label!), value!);
    }
    await userEvent.selectOptions(screen.getByLabelText("State or union territory"), "Delhi");
    await userEvent.click(screen.getByRole("button", { name: "Save and deliver here" }));
    await waitFor(() => expect(document.activeElement?.id).toBe("s2-h"));
    expect(document.querySelector('.cstep[data-cstep="1"] .cstep-summary')?.textContent).toBe(
      "Asha Verma, B-12, Green Park, New Delhi 110075",
    );
    await userEvent.click(screen.getByRole("button", { name: "Change delivery address" }));
    expect(await screen.findByRole("radio", { name: /Asha Verma/ })).toBeChecked();
  });

  it("a signed-in cart that needs no prescription goes from address to payment", async () => {
    loaded(viewOf({ addresses: [PRIYA], rx: { needed: false, saved: [], past: [] } }));
    page();
    await screen.findByText("Total payable");
    await deliver();
    await waitFor(() => expect(document.activeElement?.id).toBe("s3-h"));
    expect(document.querySelector('.cstep[data-cstep="2"] .cstep-summary')?.textContent).toBe(
      "No prescription needed",
    );
  });

  it("a full address book re-reads the checkout without a loading state, so the missing card appears and the typed form stays", async () => {
    const nine = Array.from({ length: 9 }, (_, i) => addressView({ id: `x${i}`, isDefault: i === 0 }));
    loaded(viewOf({ addresses: nine }));
    add.mockResolvedValue({ ok: false, error: "address_limit" });
    page();
    await screen.findByText("Total payable");
    expect(screen.getAllByRole("radio")).toHaveLength(9);
    await userEvent.click(screen.getByRole("button", { name: "Add a new address" }));
    for (const [label, value] of [
      ["Full name", "Asha Verma"],
      ["Mobile number", "9876543210"],
      ["Flat, house no., building", "B-12, Green Park"],
      ["Area, street, sector", "Near the market"],
      ["Pincode", "110075"],
      ["City or town", "New Delhi"],
    ]) {
      await userEvent.type(screen.getByLabelText(label!), value!);
    }
    await userEvent.selectOptions(screen.getByLabelText("State or union territory"), "Delhi");
    // The tenth card, saved elsewhere, arrives with the re-read.
    const ten = [...nine, addressView({ id: "x9", name: "Saved Elsewhere", isDefault: false })];
    loaded(viewOf({ addresses: ten }));
    await userEvent.click(screen.getByRole("button", { name: "Save and deliver here" }));
    await waitFor(() => expect(screen.getAllByRole("radio")).toHaveLength(10));
    expect(get).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Loading your checkout…")).toBeNull();
    expect(screen.getByLabelText("Full name")).toHaveValue("Asha Verma");
    expect(screen.getByText(/You have 10 saved addresses/)).toBeInTheDocument();
  });

  it("a failed re-read leaves the page as it was", async () => {
    loaded(viewOf({ addresses: [PRIYA] }));
    add.mockResolvedValue({ ok: false, error: "address_limit" });
    page();
    await screen.findByText("Total payable");
    await userEvent.click(screen.getByRole("button", { name: "Add a new address" }));
    for (const [label, value] of [
      ["Full name", "Asha Verma"],
      ["Mobile number", "9876543210"],
      ["Flat, house no., building", "B-12, Green Park"],
      ["Area, street, sector", "Near the market"],
      ["Pincode", "110075"],
      ["City or town", "New Delhi"],
    ]) {
      await userEvent.type(screen.getByLabelText(label!), value!);
    }
    await userEvent.selectOptions(screen.getByLabelText("State or union territory"), "Delhi");
    get.mockResolvedValue({ ok: false, error: "network" });
    await userEvent.click(screen.getByRole("button", { name: "Save and deliver here" }));
    await screen.findByText(/You have 10 saved addresses/);
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("radio")).toBeInTheDocument();
    expect(screen.queryByText(/couldn’t load your checkout/)).toBeNull();
  });
});
