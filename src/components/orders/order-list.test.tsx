import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SIGNED_IN_EVENT } from "@/components/auth/events";
import { fetchSessionState } from "@/components/auth/session-state";
import { LiveRegion } from "@/components/feedback/live-region";
import type { OrderSummary } from "@/server/orders/view";
import { findClaims } from "../../../tests/helpers/claims";
import { ORDER_COPY } from "./order-copy";
import { OrderList } from "./order-list";
import { listOrders } from "./orders-api";

const openLogin = vi.hoisted(() => vi.fn());
vi.mock("@/components/auth/account-pill", () => ({ openLogin }));
vi.mock("./orders-api", () => ({ listOrders: vi.fn() }));
vi.mock("@/components/auth/session-state", () => ({ fetchSessionState: vi.fn() }));
const session = vi.mocked(fetchSessionState);
const list = vi.mocked(listOrders);

const summary = (over: Partial<OrderSummary>): OrderSummary => ({
  number: "AAR-2611-00042",
  status: "placed",
  placedAt: "2026-11-16T05:12:00.000Z",
  itemsLabel: "Sacuwin 100 × 2, Hyloage Eye Drops × 1",
  packs: 3,
  payablePaise: 117_900,
  ...over,
});

const THREE = [
  summary({}),
  summary({
    number: "AAR-2610-00017",
    status: "delivered",
    placedAt: "2026-10-22T05:00:00.000Z",
    itemsLabel: "Bemptor-180 × 2, Vildage-M 50/500 × 3",
    payablePaise: 121_500,
  }),
  summary({
    number: "AAR-2609-00008",
    status: "cancelled",
    placedAt: "2026-09-09T05:00:00.000Z",
    itemsLabel: "Caftop Eye Drops × 1",
    payablePaise: 24_300,
  }),
];

const C_LIST = ORDER_COPY.list;
const rows = () => Array.from(document.querySelectorAll<HTMLAnchorElement>("a.oitem"));
const text = () => document.body.textContent ?? "";

beforeEach(() => {
  vi.resetAllMocks();
  session.mockResolvedValue({ state: "in", name: "Asha", id: "aaa" });
});

describe("the order list when the session changes elsewhere", () => {
  // The rows are in the DOM one commit before the watch's passive effect has attached its
  // listener; a wake dispatched in that gap is lost. Flushing effects first makes it deterministic.
  const wake = async () => {
    await act(async () => {});
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  };

  it("drops its rows for the sign-in panel when the session ends in another tab", async () => {
    session.mockResolvedValue({ state: "in", name: "Asha", id: "aaa" });
    list.mockResolvedValue({ ok: true, orders: THREE, more: false });
    render(<OrderList />);
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(text()).toContain("Sacuwin 100");
    session.mockResolvedValue({ state: "out" });
    await wake();
    expect(await screen.findByRole("heading", { name: C_LIST.signInTitle })).toBeInTheDocument();
    expect(rows()).toHaveLength(0);
    expect(text()).not.toContain("Sacuwin");
    expect(text()).not.toContain("Bemptor");
  });

  it("does the same when another user signed in, and nothing for the same user", async () => {
    session.mockResolvedValue({ state: "in", name: "Asha", id: "aaa" });
    list.mockResolvedValue({ ok: true, orders: THREE, more: false });
    render(<OrderList />);
    await waitFor(() => expect(rows()).toHaveLength(3));
    await wake();
    expect(rows()).toHaveLength(3);
    session.mockResolvedValue({ state: "in", name: "Bo", id: "bbb" });
    await wake();
    expect(await screen.findByRole("heading", { name: C_LIST.signInTitle })).toBeInTheDocument();
    expect(text()).not.toContain("Sacuwin");
  });
});

describe("the order list reads the session before it shows anyone's orders", () => {
  // The rows are in the DOM one commit before the watch's passive effect has attached its
  // listener; a wake dispatched in that gap is lost. Flushing effects first makes it deterministic.
  const wake = async () => {
    await act(async () => {});
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  };

  it("shows no rows, and asks for none, while the session read is slow", async () => {
    let answer!: (s: Awaited<ReturnType<typeof fetchSessionState>>) => void;
    session.mockReturnValue(new Promise((r) => (answer = r)));
    list.mockResolvedValue({ ok: true, orders: THREE, more: false });
    render(<OrderList />);
    await act(async () => {});
    expect(screen.getByText("Loading your orders…")).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(0);
    await act(async () => answer({ state: "in", name: "Asha", id: "aaa" }));
    await waitFor(() => expect(rows()).toHaveLength(3));
  });

  it("a failed session read shows the failure with no rows and never asks for the list", async () => {
    session.mockResolvedValue({ state: "unknown" });
    render(<OrderList />);
    expect(await screen.findByText(/couldn’t load your orders/)).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(0);
    // Try again reads the session again, then the list.
    session.mockResolvedValue({ state: "in", name: "Asha", id: "aaa" });
    list.mockResolvedValue({ ok: true, orders: THREE, more: false });
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(rows()).toHaveLength(3));
  });

  it("a signed-out session shows the panel without asking for the list", async () => {
    session.mockResolvedValue({ state: "out" });
    render(<OrderList />);
    expect(await screen.findByRole("heading", { name: C_LIST.signInTitle })).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
  });

  it("the watch compares with the user the rows were read for, never one it sees later", async () => {
    session.mockResolvedValue({ state: "in", name: "Asha", id: "aaa" });
    list.mockResolvedValue({ ok: true, orders: THREE, more: false });
    render(<OrderList />);
    await waitFor(() => expect(rows()).toHaveLength(3));
    // Someone else signed in before the first wake-up: their id must not become the baseline.
    session.mockResolvedValue({ state: "in", name: "Bo", id: "bbb" });
    await wake();
    expect(await screen.findByRole("heading", { name: C_LIST.signInTitle })).toBeInTheDocument();
    expect(text()).not.toContain("Sacuwin");
  });
});

describe("the order list", () => {
  it("links each order to its page, in the order given, as the prototype's rows", async () => {
    list.mockResolvedValue({ ok: true, orders: THREE, more: false });
    render(<OrderList />);
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(rows().map((a) => a.getAttribute("href"))).toEqual([
      "/order/AAR-2611-00042",
      "/order/AAR-2610-00017",
      "/order/AAR-2609-00008",
    ]);
    const first = rows()[0]!;
    expect(first.querySelector(".oitem-no")!.textContent).toBe("AAR-2611-00042");
    expect(first.querySelector(".oitem-what")!.textContent).toBe(
      "Sacuwin 100 × 2, Hyloage Eye Drops × 1",
    );
    expect(first.querySelector(".oitem-when")!.textContent).toBe("Placed 16 Nov 2026");
    expect(first.querySelector(".oitem-total")!.textContent).toBe("₹1,179");
    expect(findClaims(text())).toEqual([]);
  });

  it("tags the status with the prototype's tone and words", async () => {
    list.mockResolvedValue({ ok: true, orders: THREE, more: false });
    render(<OrderList />);
    await waitFor(() => expect(rows()).toHaveLength(3));
    const tag = (i: number) => rows()[i]!.querySelector(".tag")!;
    expect([tag(0).className, tag(0).textContent]).toEqual(["tag tag--wait", "Pharmacist check"]);
    expect([tag(1).className, tag(1).textContent]).toEqual(["tag tag--done", "Delivered"]);
    expect([tag(2).className, tag(2).textContent]).toEqual(["tag tag--off", "Cancelled"]);
  });

  it.each([
    ["pending_payment", "Awaiting payment"],
    ["on_hold", "On hold"],
    ["confirmed", "Confirmed"],
    ["packed", "Packed"],
    ["shipped", "Shipped"],
  ] as const)("says %s as %s", async (status, label) => {
    list.mockResolvedValue({ ok: true, orders: [summary({ status })], more: false });
    render(<OrderList />);
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]!.querySelector(".tag")!.textContent).toBe(label);
  });

  it("never says a payment was or was not taken for an order awaiting payment", async () => {
    list.mockResolvedValue({
      ok: true,
      orders: [summary({ status: "pending_payment" }), summary({ status: "cancelled" })],
      more: false,
    });
    render(<OrderList />);
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(text()).not.toMatch(/nothing was charged|to pay online/i);
  });

  it("signed out shows the sign-in panel, whose link opens the dialog back to the list", async () => {
    list.mockResolvedValue({ ok: false, error: "unauthenticated" });
    render(<OrderList />);
    const link = await screen.findByRole("link", { name: "Sign in" });
    expect(link.getAttribute("href")).toBe("/login?next=%2Faccount%2Forders");
    await userEvent.click(link);
    expect(openLogin).toHaveBeenCalledWith("/account/orders", { returnFocusId: "orders-list" });
    expect(rows()).toHaveLength(0);
  });

  it("reads the list again after a sign-in and moves focus into it", async () => {
    list.mockResolvedValueOnce({ ok: false, error: "unauthenticated" });
    render(<OrderList />);
    await screen.findByRole("link", { name: "Sign in" });
    list.mockResolvedValue({ ok: true, orders: THREE, more: false });
    await act(async () => void window.dispatchEvent(new Event(SIGNED_IN_EVENT)));
    await waitFor(() => expect(rows()).toHaveLength(3));
    await waitFor(() => expect(document.activeElement?.id).toBe("orders-list"));
  });

  it("no orders is the empty state with a way to browse", async () => {
    list.mockResolvedValue({ ok: true, orders: [], more: false });
    render(<OrderList />);
    expect(await screen.findByRole("heading", { name: "No orders yet" })).toBeInTheDocument();
    const browse = screen.getByRole("link", { name: "Browse medicines" });
    expect(browse.getAttribute("href")).toBe("/#medicines");
    expect(rows()).toHaveLength(0);
  });

  it("a failed read says so and can be tried again, with focus landing in the result", async () => {
    list.mockResolvedValueOnce({ ok: false, error: "network" });
    render(<OrderList />);
    expect(await screen.findByText(/couldn’t load your orders/)).toBeInTheDocument();
    list.mockResolvedValue({ ok: true, orders: THREE, more: false });
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(rows()).toHaveLength(3));
    await waitFor(() => expect(document.activeElement?.id).toBe("orders-list"));
  });

  it("announces every failure, and a second failed try puts focus on the message, not on the page", async () => {
    const live = document.createElement("div");
    live.id = "live";
    document.body.append(live);
    list.mockResolvedValue({ ok: false, error: "network" });
    render(<OrderList />);
    await waitFor(() => expect(live.textContent).toBe(C_LIST.failed));
    live.textContent = "";
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(live.textContent).toBe(C_LIST.failed));
    await waitFor(() => expect(document.activeElement?.id).toBe("orders-failed"));
    live.remove();
  });

  it("is a list of links, with a note when only the 50 most recent are shown", async () => {
    list.mockResolvedValue({ ok: true, orders: THREE, more: false });
    const { unmount } = render(<OrderList />);
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(screen.getByRole("list")).toHaveAttribute("id", "orders-list");
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(text()).not.toContain(C_LIST.capped);
    unmount();
    list.mockResolvedValue({ ok: true, orders: THREE, more: true });
    render(<OrderList />);
    expect(await screen.findByText(C_LIST.capped)).toBeInTheDocument();
    expect(C_LIST.capped).toBe("Showing your 50 most recent orders");
  });

  it("shows a loading line, not the empty state, while the list is read", () => {
    list.mockReturnValue(new Promise(() => {}));
    render(<OrderList />);
    expect(within(document.body).getByText("Loading your orders…")).toBeInTheDocument();
    expect(text()).not.toContain("No orders yet");
  });
});

describe("the order list: who (P12 M1)", () => {
  it("a session without a user id is a failure: the list is never asked for", async () => {
    session.mockResolvedValue({ state: "in", name: "Asha" });
    render(<OrderList />);
    expect(await screen.findByText(C_LIST.failed)).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
  });

  it("another user signing in in place clears the live region", async () => {
    list.mockResolvedValue({ ok: true, orders: THREE, more: false });
    render(
      <>
        <OrderList />
        <LiveRegion />
      </>,
    );
    await waitFor(() => expect(rows()).toHaveLength(3));
    document.getElementById("live")!.textContent = "said for Asha";
    session.mockResolvedValue({ state: "in", name: "Bo", id: "bbb" });
    list.mockResolvedValue({ ok: true, orders: THREE.slice(0, 1), more: false });
    await act(async () => void window.dispatchEvent(new Event(SIGNED_IN_EVENT)));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(document.getElementById("live")).toHaveTextContent("");
  });
});

describe("the order list: a back/forward-cache restore (P12 I1)", () => {
  it("drops the rows for the loading line at once and reloads", async () => {
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    try {
      list.mockResolvedValue({ ok: true, orders: THREE, more: false });
      render(<OrderList />);
      await waitFor(() => expect(rows()).toHaveLength(3));
      await act(async () => {}); // effects flushed: the watch knows the list shows
      act(
        () => void window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })),
      );
      expect(rows()).toHaveLength(0);
      expect(screen.getByText(C_LIST.loading)).toBeInTheDocument();
      expect(screen.queryByText(C_LIST.signInTitle)).toBeNull();
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      reload.mockRestore();
    }
  });
});
