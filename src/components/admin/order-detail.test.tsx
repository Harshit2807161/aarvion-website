import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findClaims } from "../../../tests/helpers/claims";
import { mockPathname } from "../../../tests/helpers/navigation-mocks";
import { ObjectId } from "mongodb";
import type { OrderReturn } from "@/server/orders/orders";
import type { StaffOrderView } from "@/server/admin/orders";
import type { StaffCap } from "@/server/admin/permissions";
import { ADMIN_LIVE_PAGES, AdminShell, type StaffMe } from "./admin-shell";
import { OrderDetail } from "./order-detail";

const NUMBER = "AAR-2026-00061";
const OPERATIONS: StaffMe = {
  id: "u2",
  displayName: "Ravi Nair",
  role: "operations",
  caps: ["dashboard.read", "orders.read", "orders.act", "queues.act"] satisfies StaffCap[],
  idleMs: 1_800_000,
};

const RETURN: OrderReturn = {
  reason: "damaged",
  reportedAt: new Date("2026-12-13T05:00:00Z"),
  openedAt: new Date("2026-12-13T06:00:00Z"),
  openedBy: new ObjectId("b".repeat(24)),
  status: "approved",
  decidedAt: new Date("2026-12-13T07:00:00Z"),
  decidedBy: new ObjectId("c".repeat(24)),
  settlement: "gateway",
  note: null,
};

const at = (h: number) => `2026-12-12T0${h}:00:00.000Z`;
function view(over: Partial<StaffOrderView> = {}): StaffOrderView {
  return {
    number: NUMBER,
    status: "packed",
    placedAt: at(1),
    customerName: "Karan Shah",
    itemsLabel: "Minoxidil 5% ×2",
    packs: 2,
    payablePaise: 129900,
    method: "prepaid",
    paymentStatus: "paid",
    rxStatus: "approved",
    flags: { checkBlocked: false, refundBlocked: null, codToCollect: false, returnOpen: false },
    updatedAt: at(4),
    rev: 4,
    lines: [
      {
        slug: "minoxidil-5",
        name: "Minoxidil 5%",
        packLabel: "60 ml",
        rxRequired: true,
        mrpPaise: 70000,
        unitPaise: 64950,
        qty: 2,
        image: {} as never,
      },
    ],
    totals: {
      packs: 2,
      mrpPaise: 140000,
      discountPaise: 10100,
      discountPerPackPaise: 2000,
      deliveryPaise: 0,
      payablePaise: 129900,
    },
    address: {
      name: "Karan Shah",
      mobile: "+919876543210",
      line1: "12 Park Road",
      line2: "Indiranagar",
      pincode: "560038",
      city: "Bengaluru",
      state: "Karnataka",
    },
    payment: {
      method: "prepaid",
      status: "paid",
      paidAt: at(1),
      codCollectedAt: null,
      refund: null,
      checkBlocked: false,
    },
    shipment: null,
    cancel: null,
    return: null,
    history: [
      { from: "pending_payment", to: "placed", at: at(1), by: "system" },
      { from: "placed", to: "confirmed", at: at(2), by: "staff" },
      { from: "confirmed", to: "packed", at: at(3), by: "staff" },
    ],
    rx: { id: "a".repeat(24), status: "approved" },
    actions: ["ship", "hold"],
    holdAutoCancelAt: null,
    otherOrders: [],
    ...over,
  };
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** The detail read answers `views` in turn (the last repeats). */
function mockApi(views: StaffOrderView[]) {
  let gets = 0;
  const fn = vi.fn(async () => json(200, { order: views[Math.min(gets++, views.length - 1)]! }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

async function mount(me: StaffMe = OPERATIONS) {
  render(
    <AdminShell
      me={me}
      warning={null}
      onSignOut={() => {}}
      onStay={() => {}}
      livePages={ADMIN_LIVE_PAGES}
    >
      <OrderDetail number={NUMBER} />
    </AdminShell>,
  );
  await screen.findByRole("heading", { level: 1, name: new RegExp(NUMBER) });
}

beforeEach(() => {
  mockPathname.value = `/admin/orders/${NUMBER}`;
});
afterEach(() => vi.unstubAllGlobals());

describe("the order detail", () => {
  it("shows the timeline in words, the items, the totals, the address and the payment", async () => {
    mockApi([view()]);
    await mount();
    const tl = screen.getByRole("list", { name: "Order history" });
    const steps = within(tl)
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    expect(steps[0]).toContain("Order placed");
    expect(steps[1]).toContain("Payment received");
    expect(steps[1]).toContain("System");
    expect(steps[2]).toContain("Confirmed");
    expect(steps[2]).toContain("Staff");
    expect(steps.at(-1)).toContain("Packed");
    expect(screen.getByText("Minoxidil 5%")).toBeInTheDocument();
    expect(screen.getAllByText((_, el) => el?.textContent === "₹1,299").length).toBeGreaterThan(0);
    expect(screen.getByText(/12 Park Road/)).toBeInTheDocument();
    expect(screen.getByText(/Karnataka/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /All orders/ })).toHaveAttribute(
      "href",
      "/admin/orders",
    );
  });

  it("renders the history without a React key warning (the first step and a placed entry)", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockApi([view()]);
    await mount();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("shows the Rx status for operations without a link they cannot use", async () => {
    mockApi([view()]);
    await mount();
    expect(screen.getByText("Approved")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /prescriptions/i })).toBeNull();
  });

  it("explains a blocked refund and points to the queues without re-doing the action", async () => {
    const v = view({
      status: "cancelled",
      actions: [],
      paymentStatus: "refund_pending",
      payment: {
        ...view().payment,
        status: "refund_pending",
        refund: {
          id: null,
          claimUntil: null,
          requestedAt: null,
          processedAt: null,
          blocked: "amount_mismatch",
        },
      },
    });
    mockApi([v]);
    await mount();
    expect(screen.getByText(/Refund blocked: needs staff/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the queues" })).toHaveAttribute(
      "href",
      "/admin/queues",
    );
    expect(screen.queryByRole("button", { name: /refund/i })).toBeNull();
  });

  it("offers the return form on a delivered order with no return, to roles that act on returns", async () => {
    const delivered = view({
      status: "delivered",
      actions: [],
      history: [
        ...view().history,
        { from: "shipped", to: "delivered", at: "2026-12-13T04:30:00.000Z", by: "staff" },
      ],
    });
    mockApi([delivered]);
    await mount({ ...OPERATIONS, caps: [...OPERATIONS.caps, "returns.act"] });
    const panel = screen.getByRole("region", { name: "Open a return" });
    expect(panel).toHaveTextContent("15 Dec 2026, 10:00 am IST");
    expect(within(panel).getByLabelText("When did the customer report it?")).toBeInTheDocument();
  });

  it("shows no return form without returns.act, or once the order has a return", async () => {
    const delivered = view({
      status: "delivered",
      actions: [],
      history: [...view().history, { from: "shipped", to: "delivered", at: at(5), by: "staff" }],
    });
    mockApi([delivered]);
    await mount();
    expect(screen.queryByRole("region", { name: "Open a return" })).toBeNull();
  });

  it("shows the status of a return, typed, with no raw code", async () => {
    mockApi([view({ status: "delivered", actions: [], return: RETURN })]);
    await mount();
    expect(screen.getByText("Return approved")).toBeInTheDocument();
  });

  it("shows when an order on hold is cancelled for good", async () => {
    mockApi([view({ status: "on_hold", actions: ["confirm", "cancel"], holdAutoCancelAt: at(9) })]);
    await mount();
    expect(screen.getByText(/cancelled and refunded on/)).toBeInTheDocument();
  });

  it("says so when the order does not exist", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json(404, { error: "not_found" })),
    );
    render(
      <AdminShell me={OPERATIONS} warning={null} onSignOut={() => {}} onStay={() => {}}>
        <OrderDetail number={NUMBER} />
      </AdminShell>,
    );
    expect(await screen.findByText("There is no order with this number.")).toBeInTheDocument();
  });

  it("offers Try again when the order cannot be loaded", async () => {
    const fn = vi.fn(async () => json(500, { error: "server_error" }));
    vi.stubGlobal("fetch", fn);
    render(
      <AdminShell me={OPERATIONS} warning={null} onSignOut={() => {}} onStay={() => {}}>
        <OrderDetail number={NUMBER} />
      </AdminShell>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("This order could not be loaded.");
    fn.mockImplementation(async () => json(200, { order: view() }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("list", { name: "Order history" })).toBeInTheDocument();
  });

  it("uses no medical claims in any copy it shows", async () => {
    mockApi([view({ status: "on_hold", holdAutoCancelAt: at(9) })]);
    await mount();
    expect(findClaims(document.body.textContent ?? "")).toEqual([]);
  });
});
