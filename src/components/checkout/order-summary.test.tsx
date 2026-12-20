import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ROUTES } from "@/config/routes";
import type { CheckoutView } from "@/server/orders/checkout";
import { cartTotals } from "@/server/catalogue/cart-totals";
import { pricedLine } from "../../../tests/helpers/cart";
import { OrderSummary } from "./order-summary";

const LINES = [pricedLine(2), pricedLine(1, { slug: "win2age", name: "Win2Age", mrpPaise: 30000 })];
const VIEW: CheckoutView = {
  cart: { lines: LINES, totals: cartTotals(LINES), removed: [] },
  cartRev: 3,
  addresses: [],
  rx: { needed: true, saved: [], past: [] },
  payment: {
    onlineEnabled: false,
    codLimitPaise: 500_000,
    cod: { allowed: true, reason: null },
    prepaidTotals: null,
  },
  keyId: null,
};

/** A matchMedia whose single query can be flipped, as when a tablet is rotated. */
function stubViewport(narrow: boolean) {
  const listeners = new Set<(e: { matches: boolean }) => void>();
  const mq = {
    matches: narrow,
    addEventListener: (_: string, l: (e: { matches: boolean }) => void) => listeners.add(l),
    removeEventListener: (_: string, l: (e: { matches: boolean }) => void) => listeners.delete(l),
  };
  vi.stubGlobal("matchMedia", () => mq);
  return (next: boolean) => {
    mq.matches = next;
    listeners.forEach((l) => l({ matches: next }));
  };
}
afterEach(() => vi.unstubAllGlobals());

describe("OrderSummary", () => {
  it("shows the toggle with the total, the packs, read-only lines, the receipt and Edit cart", () => {
    render(<OrderSummary view={VIEW} method={null} />);
    const sum = document.querySelector("details.co-sum")!;
    expect(sum.hasAttribute("open")).toBe(true);
    expect(sum.querySelector(".co-sum-toggle")?.textContent).toContain("Order summary");
    expect(sum.querySelector(".co-items-head")?.textContent).toContain("3 packs");
    expect(sum.querySelectorAll("ul.lines--compact li.line")).toHaveLength(2);
    // Read-only: a quantity changed here would not reach the checkout page's view.
    expect(sum.querySelector("ul.lines button")).toBeNull();
    expect(sum.querySelector("li.line .line-qty")?.textContent).toBe("Qty 2");
    expect(screen.getByText("Total payable")).toBeInTheDocument();
    expect(screen.getByText("Inclusive of all taxes")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Edit cart" }).getAttribute("href")).toBe(ROUTES.cart);
  });

  it("is a group, not an aside: no nested landmark inside main", () => {
    const { container } = render(<OrderSummary view={VIEW} method={null} />);
    expect(container.querySelector("aside")).toBeNull();
    expect(container.querySelector(".co-aside")?.getAttribute("role")).toBe("group");
  });

  it("starts closed at 960px and narrower, where it sits above the steps as a toggle", () => {
    stubViewport(true);
    render(<OrderSummary view={VIEW} method={null} />);
    expect(document.querySelector("details.co-sum")?.hasAttribute("open")).toBe(false);
  });

  it("opens again when the viewport widens past 960px, so the total can always be reached", () => {
    const setNarrow = stubViewport(true);
    render(<OrderSummary view={VIEW} method={null} />);
    const sum = document.querySelector<HTMLDetailsElement>("details.co-sum")!;
    expect(sum.open).toBe(false);
    act(() => setNarrow(false));
    expect(sum.open).toBe(true);
  });
});
