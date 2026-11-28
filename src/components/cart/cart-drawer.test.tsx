import { act, fireEvent, render, screen } from "@testing-library/react";
import Link from "next/link";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as sessionState from "@/components/auth/session-state";
import { LOGIN_EVENT } from "@/components/auth/account-pill";
import { LiveRegion } from "@/components/feedback/live-region";
import * as api from "@/lib/cart/api";
import { cartStore, resetCartStore } from "@/lib/cart/store";
import type { PricedLine } from "@/server/cart/service";
import { cartTotals } from "@/server/catalogue/cart-totals";
import { pricedLine, seedGuest } from "../../../tests/helpers/cart";
import { mockPathname } from "../../../tests/helpers/navigation-mocks";
import { EmptyState } from "@/components/shell/empty-state";
import { CartDrawer } from "./cart-drawer";
import { CartPill } from "./cart-pill";
import { loadCartDrawer } from "./load-cart-drawer";

// The drawer module is loaded through this one function, so a test can count the loads.
vi.mock("./load-cart-drawer", () => ({
  loadCartDrawer: vi.fn(() => import("./cart-drawer").then((m) => ({ default: m.CartDrawer }))),
}));

vi.mock("@/lib/cart/api", () => ({
  getCart: vi.fn(),
  addItem: vi.fn(),
  setQty: vi.fn(),
  removeItem: vi.fn(),
  mergeCart: vi.fn(),
  quoteCart: vi.fn(),
}));
const m = vi.mocked(api);
vi.mock("@/components/auth/session-state", () => ({ fetchSessionState: vi.fn() }));
const session = vi.mocked(sessionState.fetchSessionState);

const SACU = pricedLine(1);
const WIN = pricedLine(1, { slug: "win2age", name: "Win2Age", mrpPaise: 30000 });
const HYLO = pricedLine(1, { slug: "hyloage", name: "Hyloage", mrpPaise: 20000 });
const KNOWN = { "sacuwin-100": { name: "Sacuwin 100", rx: true } };
const viewOf = (lines: PricedLine[]) => ({ lines, totals: cartTotals(lines), removed: [] });
const quotes = (...lines: PricedLine[]) =>
  m.quoteCart.mockImplementation(() => Promise.resolve({ ok: true, view: viewOf(lines) }));

/** Lets the lazy quote chunk arrive and the 400 ms debounce pass. */
const settle = async () => {
  await act(async () => {
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(500);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(400);
  });
};
const pill = () => document.querySelector<HTMLAnchorElement>(".sh-cart")!;
const drawer = () => screen.getByRole("dialog", { name: /^Your cart/ });

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  sessionStorage.clear();
  vi.resetAllMocks();
  vi.mocked(loadCartDrawer).mockImplementation(() =>
    import("./cart-drawer").then((mod) => ({ default: mod.CartDrawer })),
  );
  window.history.replaceState(null, "", "/"); // a followed click in an earlier test moves jsdom to /cart
  resetCartStore();
  mockPathname.value = "/";
  session.mockResolvedValue({ state: "out" });
});
afterEach(() => {
  vi.useRealTimers();
});

// First in the file: `React.lazy` in cart-pill.tsx loads the drawer module once per test run.
describe("CartPill opens the cart drawer", () => {
  const renderPill = () =>
    render(
      <>
        <CartPill />
        <LiveRegion />
      </>,
    );
  async function clickPill() {
    expect(fireEvent.click(pill())).toBe(false); // default prevented: no navigation to /cart
    await settle(); // the drawer chunk
    await settle(); // the quote it starts on open
  }

  it("loads the drawer once, on the first plain click, and shows it with the cart", async () => {
    seedGuest({ "sacuwin-100": 1 });
    quotes(SACU);
    renderPill();
    expect(loadCartDrawer).not.toHaveBeenCalled();
    await clickPill();
    expect(drawer()).toHaveAccessibleName("Your cart 1 pack");
    expect(drawer().querySelectorAll("li.line")).toHaveLength(1);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await settle();
    await clickPill();
    expect(drawer()).toBeInTheDocument();
    expect(loadCartDrawer).toHaveBeenCalledTimes(1);
  });

  it("Escape returns focus to the pill", async () => {
    seedGuest({ "sacuwin-100": 1 });
    quotes(SACU);
    renderPill();
    await clickPill();
    expect(drawer().contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(pill());
  });

  it("a line's + inside the drawer changes the pill count", async () => {
    seedGuest({ "sacuwin-100": 1 });
    quotes(SACU);
    renderPill();
    await clickPill();
    fireEvent.click(screen.getByRole("button", { name: "One more Sacuwin 100" }));
    expect(pill()).toHaveAttribute("aria-label", "Cart, 2 packs");
  });

  it("a guest's Checkout closes the drawer and asks for sign-in, returning focus to the pill", async () => {
    seedGuest({ "sacuwin-100": 1 });
    quotes(SACU);
    renderPill();
    await clickPill();
    const asked = vi.fn();
    window.addEventListener(LOGIN_EVENT, asked);
    fireEvent.click(drawer().querySelector("[data-checkout]")!);
    await settle();
    window.removeEventListener(LOGIN_EVENT, asked);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((asked.mock.calls[0]![0] as CustomEvent).detail).toEqual({
      next: "/checkout",
      returnFocusId: pill().id,
    });
    expect(pill().id).toBe("cart-pill");
  });

  it("prefetches the drawer on hover, without opening it", async () => {
    renderPill();
    fireEvent.pointerEnter(pill());
    await settle();
    expect(loadCartDrawer).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { button: 1 }])(
    "leaves a modified or non-primary click (%o) to the browser",
    async (mods) => {
      renderPill();
      expect(fireEvent.click(pill(), mods)).toBe(true);
      await settle();
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("on /cart itself the pill follows its link", async () => {
    window.history.replaceState(null, "", "/cart");
    renderPill();
    expect(fireEvent.click(pill())).toBe(true);
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

/** The drawer as the header mounts it: beside the pill, which it returns focus to. */
function Harness() {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <CartPill />
      <button ref={ref} type="button" onClick={() => setOpen(true)}>
        open
      </button>
      <CartDrawer open={open} onOpenChange={setOpen} returnFocusTo={ref} known={KNOWN} />
      <LiveRegion />
    </>
  );
}

async function openDrawer() {
  const view = render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "open" }));
  await settle();
  await settle();
  return view;
}

describe("CartDrawer", () => {
  it("is a dialog named Your cart with N packs, compact lines, the mini summary and two actions", async () => {
    seedGuest({ "sacuwin-100": 1 });
    quotes(SACU);
    await openDrawer();
    expect(drawer()).toHaveAccessibleName("Your cart 1 pack");
    expect(drawer().querySelectorAll("ul.lines.lines--compact > li.line")).toHaveLength(1);
    expect(drawer().querySelector(".sum--mini")).not.toBeNull();
    expect(screen.getByRole("link", { name: "View cart" })).toHaveAttribute("href", "/cart");
    // Guest: Checkout goes through sign-in, as on /cart (CheckoutLink).
    expect(drawer().querySelector("[data-checkout]")).toHaveAttribute(
      "href",
      "/login?next=%2Fcheckout",
    );
    expect(screen.getByRole("button", { name: "Close cart" })).toBeInTheDocument();
  });

  it("prices a stored guest cart on open", async () => {
    seedGuest({ "sacuwin-100": 1 });
    quotes(SACU);
    await openDrawer();
    expect(m.quoteCart).toHaveBeenCalledTimes(1);
    expect(drawer().querySelector(".sum-total")!.textContent).toContain("₹");
  });

  it("speaks through the page's one live region, which stays outside the dialog and unhidden", async () => {
    seedGuest({ "sacuwin-100": 1 });
    quotes(SACU);
    await openDrawer();
    const live = document.getElementById("live")!;
    expect(drawer().contains(live)).toBe(false);
    expect(live.closest("[aria-hidden='true']")).toBeNull();
    expect(drawer().querySelector("[aria-live]")).toBeNull();
    expect(document.querySelectorAll("[aria-live]")).toHaveLength(1);
  });

  it("a line's + inside the drawer changes the pill count", async () => {
    seedGuest({ "sacuwin-100": 1 });
    quotes(SACU);
    await openDrawer();
    fireEvent.click(screen.getByRole("button", { name: "One more Sacuwin 100" }));
    expect(pill()).toHaveAttribute("aria-label", "Cart, 2 packs");
    expect(drawer()).toHaveAccessibleName("Your cart 2 packs");
    expect(document.getElementById("live")!.textContent).toBe("");
    await settle();
    expect(document.getElementById("live")!.textContent).toBe("Sacuwin 100: 2 in cart");
  });

  it("Escape closes it and returns focus to returnFocusTo", async () => {
    seedGuest({ "sacuwin-100": 1 });
    quotes(SACU);
    await openDrawer();
    expect(drawer().contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "open" }));
  });

  it("closes on a route change", async () => {
    seedGuest({ "sacuwin-100": 1 });
    quotes(SACU);
    const view = await openDrawer();
    mockPathname.value = "/cart";
    view.rerender(<Harness />);
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("focus after Remove in the drawer", () => {
  it("goes to the next line, then the previous line, then the empty state's link", async () => {
    seedGuest({ "sacuwin-100": 1, win2age: 1, hyloage: 1 });
    quotes(SACU, WIN, HYLO);
    await openDrawer();

    fireEvent.click(screen.getByRole("button", { name: "Remove Win2Age from cart" }));
    await settle();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Remove Hyloage from cart" }),
    );
    expect(document.getElementById("live")!.textContent).toBe("Win2Age removed from cart");

    fireEvent.click(screen.getByRole("button", { name: "Remove Hyloage from cart" }));
    await settle();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Remove Sacuwin 100 from cart" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Remove Sacuwin 100 from cart" }));
    await settle();
    const browse = screen.getByRole("link", { name: "Browse medicines" });
    expect(drawer().contains(browse)).toBe(true);
    expect(document.activeElement).toBe(browse);
    expect(drawer().querySelector(".empty.empty--compact h3")!.textContent).toBe(
      "Your cart is empty",
    );
    expect(drawer().querySelector("[data-checkout]")).toBeNull();
  });

  it("a pending line (no priced view yet) is compact, named from the catalogue, and its Remove works", async () => {
    seedGuest({ "sacuwin-100": 1 });
    m.quoteCart.mockImplementation(() => Promise.resolve({ ok: false, error: "network" }) as never);
    await openDrawer();
    const row = drawer().querySelector("li.line--pending")!;
    expect(row.querySelector(".line-remove span")).toBeNull(); // compact: no "Remove" text
    expect(drawer().textContent).toContain("Updating totals…");
    expect(drawer().textContent).not.toContain("₹");
    expect(row.querySelector(".line-name")!.textContent).toContain("Sacuwin 100"); // not the slug (K7-M4)
    fireEvent.click(screen.getByRole("button", { name: "Remove Sacuwin 100 from cart" }));
    await settle();
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Browse medicines" }));
  });
});

describe("loading versus empty", () => {
  it("shows loading, not empty, while the session check is pending, then the empty state", async () => {
    let answer!: (s: { state: "out" }) => void;
    session.mockImplementation(() => new Promise((r) => (answer = r)));
    await openDrawer();
    expect(drawer().textContent).toContain("Loading your cart…");
    expect(drawer().textContent).not.toContain("Your cart is empty");
    await act(async () => answer({ state: "out" }));
    await settle();
    expect(drawer().textContent).toContain("Your cart is empty");
  });

  it("a signed-in cart loads in the drawer instead of showing empty", async () => {
    session.mockResolvedValue({ state: "in" } as never);
    let give!: () => void;
    m.getCart.mockImplementation(
      () =>
        new Promise((r) => (give = () => r({ ok: true, view: viewOf([SACU]) }) as never)) as never,
    );
    await openDrawer();
    expect(drawer().textContent).toContain("Loading your cart…");
    await act(async () => give());
    await settle();
    expect(cartStore.getMode()).toBe("user");
    expect(drawer().querySelectorAll("li.line")).toHaveLength(1);
    expect(drawer().querySelector("[data-checkout]")).toHaveAttribute("href", "/checkout");
  });

  it("a failed session check falls back to the empty state, never stuck on loading", async () => {
    session.mockResolvedValue({ state: "unknown" } as never);
    await openDrawer();
    expect(drawer().textContent).toContain("Your cart is empty");
  });
});

describe("the drawer's empty state and EmptyState stay alike (K7-M2)", () => {
  /** Each element's tag and classes, in document order, from the outer `.empty` down. */
  const skeleton = (root: Element) =>
    [root, ...root.querySelectorAll("*")].map(
      (el) => `${el.tagName.toLowerCase()}.${[...el.classList].sort().join(".")}`,
    );

  it("has EmptyState's markup, with the compact class and an h3 title", async () => {
    session.mockResolvedValue({ state: "out" });
    await openDrawer();
    const ours = skeleton(drawer().querySelector(".empty")!);
    const { container } = render(
      <EmptyState count="0" title="t" actions={<Link href="/">a</Link>}>
        b
      </EmptyState>,
    );
    const theirs = skeleton(container.querySelector(".empty")!).map((s) =>
      s === "div.empty" ? "div.empty.empty--compact" : s === "h2." ? "h3." : s,
    );
    // The drawer's link carries button classes; compare the structure around it.
    expect(ours.map((s) => s.replace(/^a\..*/, "a"))).toEqual(
      theirs.map((s) => s.replace(/^a\..*/, "a")),
    );
  });
});
