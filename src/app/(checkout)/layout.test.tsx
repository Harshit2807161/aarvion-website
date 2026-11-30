import { render } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/fonts", () => ({ fontVariables: "" }));
vi.mock("@/lib/catalogue/cached", () => ({
  getCachedCategories: vi.fn(async () => [
    { slug: "cardiology", name: "Heart care", status: "live", sortOrder: 0 },
    { slug: "urology", name: "Urinary care", status: "coming_soon", sortOrder: 5 },
  ]),
  getCachedFamily: vi.fn(async () => []),
  getCachedProducts: vi.fn(async () => [{ slug: "sacuwin-100" }]),
}));

import RootLayout from "../layout";
import CheckoutLayout from "./layout";
import { ReducedHeader } from "@/components/checkout/reduced-header";

async function renderCheckoutPage() {
  const page = await CheckoutLayout({ children: <main id="main" data-page /> });
  const html = RootLayout({ children: page }) as ReactElement<{ children: ReactElement }>;
  const body = html.props.children as ReactElement<{ children: ReactNode }>;
  return render(<>{body.props.children}</>);
}

describe("checkout layout", () => {
  it("has the reduced header: the logo home and 'Secure checkout', no search, announcement or category bar", async () => {
    const { container } = await renderCheckoutPage();
    const head = container.querySelector("header.store-head.store-head--reduced")!;
    expect(head.querySelector("p.sh-secure")?.textContent).toBe("Secure checkout");
    expect(head.querySelector("a.brand")?.getAttribute("href")).toBe("/");
    expect(container.querySelector("[role=search], input[type=search], .search")).toBeNull();
    expect(container.querySelector("[data-announce], .catbar, .sh-actions, .sh-rx")).toBeNull();
  });

  it("orders skip link, header, page, then the full store footer with only live categories", async () => {
    const { container } = await renderCheckoutPage();
    const order = ["a.skip", "header.store-head--reduced", "[data-page]", "footer#contact"].map(
      (sel) => container.querySelector(sel)!,
    );
    order.forEach((el) => expect(el).not.toBeNull());
    for (let i = 1; i < order.length; i++) {
      expect(order[i - 1]!.compareDocumentPosition(order[i]!)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    }
    const footer = order[3]!;
    expect(footer.textContent).toContain("Heart care");
    expect(footer.textContent).not.toContain("Urinary care");
  });

  it("keeps exactly one live region", async () => {
    const { container } = await renderCheckoutPage();
    expect(container.querySelectorAll("#live")).toHaveLength(1);
  });

  it("the header alone is static: no hooks, so it renders on the server", () => {
    const { container } = render(<ReducedHeader />);
    expect(container.querySelector("svg.i")).not.toBeNull();
  });
});
