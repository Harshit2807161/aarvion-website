import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OperateShell } from "@/components/shell/operate-shell";
import type { CheckoutView } from "@/server/orders/checkout";
import { cartTotals } from "@/server/catalogue/cart-totals";
import { pricedLine } from "../../../tests/helpers/cart";
import { getCheckout } from "./checkout-api";
import { CheckoutFlow } from "./checkout-flow";
import { CheckoutPage } from "./checkout-page";
import { Rail } from "./rail";
import { initialCheckout, type CheckoutState } from "./stepper";

vi.mock("./checkout-api", () => ({ getCheckout: vi.fn() }));
const get = vi.mocked(getCheckout);

const LINES = [pricedLine(2)];
const viewOf = (rxNeeded = true): CheckoutView => ({
  cart: { lines: LINES, totals: cartTotals(LINES), removed: [] },
  cartRev: 3,
  addresses: [],
  rx: { needed: rxNeeded, saved: [], past: [] },
  payment: { onlineEnabled: false, codLimitPaise: 500_000, cod: { allowed: true, reason: null } },
  keyId: null,
});
/** The page's own composition (page.tsx), with a restored state: a page component takes no props. */
const Shell = ({ state }: { state?: CheckoutState }) => (
  <CheckoutFlow initialState={state}>
    <OperateShell title="Checkout" extra={<Rail />}>
      <CheckoutPage />
    </OperateShell>
  </CheckoutFlow>
);
const at3: CheckoutState = {
  ...initialCheckout(),
  step: 3,
  done: new Set([1, 2]),
  addressId: "a",
  rxId: "r",
};
const open = (state?: CheckoutState, rxNeeded = true) => {
  get.mockResolvedValue({ ok: true, view: viewOf(rxNeeded) });
  return render(<Shell state={state} />);
};
const goto = (n: number) =>
  document.querySelector<HTMLButtonElement>(`.prog [data-goto="${n}"]`)!;

beforeEach(() => {
  vi.resetAllMocks();
});

describe("the rail and the steps share one state", () => {
  it("keeps every rail button locked until the checkout has loaded", () => {
    get.mockReturnValue(new Promise(() => {}));
    render(<Shell state={at3} />);
    expect([1, 2, 3, 4].map((n) => goto(n).disabled)).toEqual([true, true, true, true]);
    expect(document.querySelector(".prog [aria-current]")?.closest("li")?.dataset.prog).toBe("3");
  });

  it("marks the current step and the done ones; only a done step is a button", async () => {
    open(at3);
    await screen.findByText("Total payable");
    await waitFor(() => expect(goto(1).disabled).toBe(false));
    const items = [1, 2, 3, 4].map((n) => document.querySelector(`.prog-item[data-prog="${n}"]`)!);
    expect(items.map((i) => i.className.replace("prog-item", "").trim())).toEqual([
      "is-done",
      "is-done",
      "is-current",
      "",
    ]);
    expect([1, 2, 3, 4].map((n) => goto(n).disabled)).toEqual([false, false, true, true]);
    expect(document.querySelector(".prog [aria-current]")?.closest("li")?.dataset.prog).toBe("3");
    expect(document.querySelector(".cstep.is-current")?.getAttribute("data-cstep")).toBe("3");
  });

  it("going back to a done step moves the current step and focuses its heading, with no extra speech", async () => {
    open(at3);
    await screen.findByText("Total payable");
    await waitFor(() => expect(goto(1).disabled).toBe(false));
    await userEvent.click(goto(1));
    await waitFor(() => expect(document.activeElement?.id).toBe("s1-h"));
    expect(document.querySelector(".cstep.is-current")?.getAttribute("data-cstep")).toBe("1");
    expect(document.querySelector('.prog-item[data-prog="1"]')?.className).toContain("is-current");
    // Focus on the heading is what the screen reader speaks; nothing else is announced.
    expect(document.querySelectorAll("[aria-live], [role=status], [role=alert]")).toHaveLength(0);
  });

  it("does not move focus on the first render", async () => {
    open(at3);
    await screen.findByText("Total payable");
    expect(document.activeElement).toBe(document.body);
  });

  it("shows step 2 done with 'No prescription needed', and locked, when the cart needs none", async () => {
    open(at3, false);
    await screen.findByText("Total payable");
    await waitFor(() => expect(goto(1).disabled).toBe(false));
    const two = document.querySelector('.cstep[data-cstep="2"]')!;
    expect(two.className).toContain("is-done");
    expect(two.textContent).toContain("No prescription needed");
    expect(goto(2).disabled).toBe(true);
  });

  it("a step is not a done step until it is passed: the fresh page has step 1 current and nothing open", async () => {
    open();
    await screen.findByText("Total payable");
    expect(document.querySelector(".cstep.is-current")?.getAttribute("data-cstep")).toBe("1");
    expect([1, 2, 3, 4].map((n) => goto(n).disabled)).toEqual([true, true, true, true]);
    await act(async () => {});
  });
});
