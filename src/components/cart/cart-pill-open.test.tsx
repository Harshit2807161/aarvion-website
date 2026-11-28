import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PricedLine } from "@/server/cart/service";
import { cartTotals } from "@/server/catalogue/cart-totals";
import { pricedLine, seedGuest } from "../../../tests/helpers/cart";

/**
 * The pill's first open of the cart drawer. `React.lazy` in cart-pill.tsx caches the drawer once
 * loaded, and `vi.resetModules()` gives each test a fresh module graph; it lives in its own file
 * because a reset graph would split the cart store from the static imports of other tests (K7-M3).
 */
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
vi.mock("@/components/auth/session-state", () => ({ fetchSessionState: vi.fn() }));

const SACU = pricedLine(1);
const viewOf = (lines: PricedLine[]) => ({ lines, totals: cartTotals(lines), removed: [] });

/** Lets the drawer chunk, the lazy quote chunk and the 400 ms debounce pass. */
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
async function clickPill() {
  expect(fireEvent.click(pill())).toBe(false); // default prevented: no navigation to /cart
  await settle();
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});
afterEach(() => {
  vi.useRealTimers();
});

describe("CartPill's first open", () => {
  /**
   * A fresh module graph (K7-M3): `React.lazy` in cart-pill.tsx caches the drawer once loaded, so
   * the tests that count or hold the first load re-import the pill and its mocks, whatever runs
   * before them.
   */
  async function freshPill() {
    vi.resetModules();
    const api = vi.mocked(await import("@/lib/cart/api"));
    const auth = vi.mocked(await import("@/components/auth/session-state"));
    // The mocked modules survive the reset (only the module registry is reset), so reset the loader.
    const load = vi.mocked((await import("./load-cart-drawer")).loadCartDrawer);
    load.mockReset();
    load.mockImplementation(() => import("./cart-drawer").then((d) => ({ default: d.CartDrawer })));
    const { CartPill: Pill } = await import("./cart-pill");
    const { LiveRegion: Live } = await import("@/components/feedback/live-region");
    auth.fetchSessionState.mockResolvedValue({ state: "out" });
    api.quoteCart.mockImplementation(() => Promise.resolve({ ok: true, view: viewOf([SACU]) }));
    render(
      <>
        <Pill />
        <Live />
      </>,
    );
    return load;
  }

  it("loads the drawer once, on the first plain click, and shows it with the cart", async () => {
    seedGuest({ "sacuwin-100": 1 });
    const load = await freshPill();
    expect(load).not.toHaveBeenCalled();
    await clickPill();
    expect(drawer()).toHaveAccessibleName("Your cart 1 pack");
    expect(drawer().querySelectorAll("li.line")).toHaveLength(1);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await settle();
    await clickPill();
    expect(drawer()).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("while the drawer loads, the pill is busy and after 300 ms says Opening cart… (K7-M1)", async () => {
    seedGuest({ "sacuwin-100": 1 });
    const load = await freshPill();
    let arrive!: () => void;
    load.mockImplementation(
      () =>
        new Promise((resolve) => {
          arrive = () =>
            void import("./cart-drawer").then((d) => resolve({ default: d.CartDrawer }));
        }),
    );
    fireEvent.click(pill());
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    expect(pill()).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(document.getElementById("live")!.textContent).toBe("Opening cart…");
    await act(async () => arrive());
    await settle();
    expect(drawer()).toBeInTheDocument();
    expect(pill()).not.toHaveAttribute("aria-busy");
  });
});
