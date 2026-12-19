import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OperateShell } from "@/components/shell/operate-shell";
import type { CheckoutView } from "@/server/orders/checkout";
import { cartTotals } from "@/server/catalogue/cart-totals";
import { addressView } from "../../../tests/helpers/address";
import { pricedLine } from "../../../tests/helpers/cart";
import { getCheckout } from "./checkout-api";
import { CheckoutFlow, useCheckoutFlow } from "./checkout-flow";
import { CheckoutPage } from "./checkout-page";
import { Rail } from "./rail";
import { initialCheckout, type CheckoutState } from "./stepper";
import { opt } from "../../../tests/helpers/checkout-rx";

vi.mock("./checkout-api", () => ({ getCheckout: vi.fn() }));
const get = vi.mocked(getCheckout);

const LINES = [pricedLine(2)];
const viewOf = (rxNeeded = true, ids: string[] = ["a"]): CheckoutView => ({
  cart: { lines: LINES, totals: cartTotals(LINES), removed: [] },
  cartRev: 3,
  addresses: ids.map((id) => addressView({ id })),
  rx: { needed: rxNeeded, saved: [opt({ id: "r" })], past: [] },
  payment: {
    onlineEnabled: false,
    codLimitPaise: 500_000,
    cod: { allowed: true, reason: null },
    prepaidTotals: null,
  },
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
const open = (state?: CheckoutState, rxNeeded = true, ids?: string[]) => {
  get.mockResolvedValue({ ok: true, view: viewOf(rxNeeded, ids) });
  return render(<Shell state={state} />);
};
const goto = (n: number) => document.querySelector<HTMLButtonElement>(`.prog [data-goto="${n}"]`)!;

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

  it("shows a check, not the number, on a done step's dot and heading badge (as the prototype does)", async () => {
    open(at3);
    await screen.findByText("Total payable");
    const dot = (n: number) => document.querySelector(`.prog-item[data-prog="${n}"] .prog-dot`)!;
    const num = (n: number) => document.querySelector(`.cstep[data-cstep="${n}"] .cstep-num`)!;
    for (const n of [1, 2]) {
      expect(dot(n).querySelector("svg")).not.toBeNull();
      expect(dot(n).textContent).toBe("");
      expect(goto(n).textContent).toMatch(/^(Address|Prescription), done$/);
      expect(num(n).querySelector("svg")).not.toBeNull();
      expect(num(n).textContent).toBe("");
    }
    expect([dot(3).textContent, dot(4).textContent]).toEqual(["3", "4"]);
    expect([num(3).textContent, num(4).textContent]).toEqual(["3", "4"]);
    expect(dot(3).querySelector("svg")).toBeNull();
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

describe("the flow before and after the checkout loads", () => {
  /** Shows the shared state and offers a dispatch through the flow's `send`. */
  function Probe() {
    const { state, send, report } = useCheckoutFlow();
    return (
      <div>
        <output data-testid="addr">{state.addressId ?? "none"}</output>
        <button onClick={() => send({ type: "choose_address", id: "a" })}>choose</button>
        <button
          onClick={() =>
            report({
              rxNeeded: false,
              addressIds: ["a"],
              rxIds: [],
              methods: { cod: true, prepaid: false },
            })
          }
        >
          load
        </button>
      </div>
    );
  }

  it("send does nothing while rxNeeded is unknown, instead of assuming a prescription is needed", async () => {
    render(
      <CheckoutFlow>
        <Probe />
      </CheckoutFlow>,
    );
    await userEvent.click(screen.getByText("choose"));
    expect(screen.getByTestId("addr").textContent).toBe("none");
    await userEvent.click(screen.getByText("load"));
    await userEvent.click(screen.getByText("choose"));
    expect(screen.getByTestId("addr").textContent).toBe("a");
  });
  it("while an order is being placed, send does nothing and the rail is locked; a release frees both", async () => {
    function Lock() {
      const { placement, send } = useCheckoutFlow();
      return (
        <>
          <button onClick={() => placement.begin()}>begin</button>
          <button onClick={() => send({ type: "goto", step: 1 })}>back</button>
          <button onClick={() => placement.release()}>release</button>
          <output data-testid="second">{String(placement.locked)}</output>
        </>
      );
    }
    render(
      <CheckoutFlow initialState={at3}>
        <Rail />
        <Probe />
        <Lock />
      </CheckoutFlow>,
    );
    await userEvent.click(screen.getByText("load"));
    expect(goto(1).disabled).toBe(false);
    await userEvent.click(screen.getByText("begin"));
    expect(goto(1).disabled).toBe(true);
    await userEvent.click(screen.getByText("back"));
    const current = () =>
      document.querySelector(".prog [aria-current]")?.closest("li")?.dataset.prog;
    expect(current()).toBe("3");
    expect(screen.getByTestId("second").textContent).toBe("true");
    await userEvent.click(screen.getByText("release"));
    expect(goto(1).disabled).toBe(false);
    await userEvent.click(screen.getByText("back"));
    expect(current()).toBe("1");
  });

  /** A `pageshow` event (happy-dom drops `persisted` from `PageTransitionEvent`'s init). */
  const pageshow = (persisted: boolean) => Object.assign(new Event("pageshow"), { persisted });

  it("a page restored from the back-forward cache reloads, once; a normal show does nothing", () => {
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    render(
      <CheckoutFlow initialState={at3}>
        <Rail />
      </CheckoutFlow>,
    );
    act(() => {
      window.dispatchEvent(pageshow(false));
    });
    expect(reload).not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(pageshow(true));
    });
    expect(reload).toHaveBeenCalledTimes(1);
    reload.mockRestore();
  });
});

describe("a re-read of the checkout reconciles the state (M9)", () => {
  it("a chosen address that is no longer saved is cleared and the steps fall back to step 1", async () => {
    open(at3, true, ["other"]);
    await screen.findByText("Total payable");
    await waitFor(() =>
      expect(document.querySelector(".cstep.is-current")?.getAttribute("data-cstep")).toBe("1"),
    );
    expect(document.querySelectorAll(".cstep.is-done")).toHaveLength(0);
  });

  it("a cart that stops needing a prescription moves the open step 2 on to payment", async () => {
    const at2: CheckoutState = {
      ...initialCheckout(),
      step: 2,
      done: new Set([1]),
      addressId: "a",
    };
    open(at2, false);
    await screen.findByText("Total payable");
    await waitFor(() =>
      expect(document.querySelector(".cstep.is-current")?.getAttribute("data-cstep")).toBe("3"),
    );
    expect(document.querySelector('.cstep[data-cstep="2"]')?.className).toContain("is-done");
  });

  it("a chosen prescription the re-read no longer lists is dropped, back to step 2 (O16)", async () => {
    get.mockResolvedValue({
      ok: true,
      view: { ...viewOf(), rx: { needed: true, saved: [], past: [] } },
    });
    render(<Shell state={at3} />);
    await screen.findByText("Total payable");
    await waitFor(() =>
      expect(document.querySelector(".cstep.is-current")?.getAttribute("data-cstep")).toBe("2"),
    );
    expect(document.querySelector('.cstep[data-cstep="2"]')?.className).not.toContain("is-done");
  });
});
