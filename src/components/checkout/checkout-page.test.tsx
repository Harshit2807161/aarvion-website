import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import CheckoutRoute, { metadata } from "@/app/(checkout)/checkout/page";
import { ROUTES } from "@/config/routes";
import type { CheckoutView } from "@/server/orders/checkout";
import { cartTotals } from "@/server/catalogue/cart-totals";
import { findClaims } from "../../../tests/helpers/claims";
import { pricedLine } from "../../../tests/helpers/cart";
import { getCheckout } from "./checkout-api";

vi.mock("./checkout-api", () => ({ getCheckout: vi.fn() }));
const get = vi.mocked(getCheckout);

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
