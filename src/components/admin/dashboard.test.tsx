import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockPathname } from "../../../tests/helpers/navigation-mocks";
import type { DashboardCounts } from "@/server/admin/orders";
import type { StaffCap } from "@/server/admin/permissions";
import { ADMIN_LIVE_PAGES, AdminShell, type StaffMe } from "./admin-shell";
import { Dashboard } from "./dashboard";

const PHARMACIST: StaffMe = {
  id: "u1",
  displayName: "Dr Meera Rao",
  role: "pharmacist",
  caps: ["dashboard.read", "rx.read", "rx.file", "rx.decide", "orders.read"],
  idleMs: 1_800_000,
};
const OPERATIONS: StaffMe = {
  ...PHARMACIST,
  displayName: "Ravi Nair",
  role: "operations",
  caps: ["dashboard.read", "orders.read", "orders.act", "queues.act"] satisfies StaffCap[],
};

const COUNTS: DashboardCounts = {
  rxPending: 7,
  toPack: 3,
  toShip: 2,
  needsConfirm: 4,
  today: { total: 12, cod: 5, prepaid: 7 },
  queues: {
    mismatches: 2,
    checkBlocked: 0,
    refundsBlocked: 1,
    codToCollect: 0,
    returnsOpen: 0,
    returnsCashDue: 0,
    rxLapsed: 0,
    deadNotifications: 4,
  },
};
const RX_ROWS = [
  {
    id: "a".repeat(24),
    patientName: "Asha Verma",
    kind: "image",
    pages: 1,
    uploadedAt: "2026-12-12T06:55:00.000Z", // 2h 05m before the fixed clock
    status: "pending",
    orders: [
      {
        number: "AAR-2026-00041",
        status: "placed",
        itemsLabel: "x",
        method: "cod",
        needsConfirm: false,
      },
      {
        number: "AAR-2026-00042",
        status: "placed",
        itemsLabel: "x",
        method: "cod",
        needsConfirm: false,
      },
    ],
  },
];
const ORDER_ROWS = [
  {
    number: "AAR-2026-00050",
    status: "confirmed",
    placedAt: "2026-12-12T07:00:00.000Z",
    customerName: "Karan Shah",
    itemsLabel: "Minoxidil 5% ×1 +1 more",
    packs: 2,
    payablePaise: 129900,
    method: "prepaid",
    paymentStatus: "paid",
    rxStatus: null,
    flags: {
      checkBlocked: false,
      refundBlocked: null,
      codToCollect: false,
      codCollected: false,
      returnOpen: false,
    },
    updatedAt: "2026-12-12T08:48:00.000Z", // 12m before the clock
    rev: 3,
  },
];

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
function mockApi(counts: unknown = COUNTS) {
  const fn = vi.fn(async (url: string) => {
    if (url === "/api/admin/dashboard") return json(200, counts);
    if (url.startsWith("/api/admin/prescriptions?"))
      return json(200, { rows: RX_ROWS, next: null });
    if (url.startsWith("/api/admin/orders?")) return json(200, { rows: ORDER_ROWS, next: null });
    return json(404, { error: "not_found" });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
const callsTo = (fn: ReturnType<typeof mockApi>, prefix: string) =>
  fn.mock.calls.filter((c) => (c[0] as string).startsWith(prefix));

async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}
async function mount(me: StaffMe = PHARMACIST) {
  render(
    <AdminShell
      me={me}
      warning={null}
      onSignOut={() => {}}
      onStay={() => {}}
      livePages={ADMIN_LIVE_PAGES}
    >
      <Dashboard />
    </AdminShell>,
  );
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-12T09:00:00Z") });
  mockPathname.value = "/admin";
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Dashboard counts", () => {
  it("renders the five cells from the response, with the online and COD split", async () => {
    mockApi();
    await mount();
    const cells = within(screen.getByRole("list", { name: "Work waiting" }));
    const cell = (label: string) => cells.getByText(label).closest("a")!;
    expect(cell("Rx awaiting review")).toHaveTextContent("7");
    expect(cell("Orders to confirm")).toHaveTextContent("4");
    expect(cell("Orders to pack")).toHaveTextContent("3");
    expect(cell("Orders to ship")).toHaveTextContent("2");
    expect(cell("Today's orders")).toHaveTextContent("12");
    expect(cell("Today's orders")).toHaveTextContent("7 online, 5 COD");
    expect(cell("Today's orders")).toHaveTextContent("unpaid and cancelled");
    expect(screen.getByRole("heading", { name: "Dashboard" })).toBeInTheDocument();
    expect(screen.getByText(/Saturday, 12 December 2026/)).toBeInTheDocument();
  });

  it("links Orders to confirm to the needs_confirm queue of the list, and each pack row to its order", async () => {
    mockApi();
    await mount();
    expect(screen.getByText("Orders to confirm").closest("a")).toHaveAttribute(
      "href",
      "/admin/orders?queue=needs_confirm",
    );
    expect(screen.getByRole("link", { name: "AAR-2026-00050" })).toHaveAttribute(
      "href",
      "/admin/orders/AAR-2026-00050",
    );
  });

  it("has no Recent activity feed", async () => {
    mockApi();
    await mount();
    expect(screen.queryByText(/recent activity/i)).not.toBeInTheDocument();
  });
});

describe("Dashboard tables", () => {
  it("lists the longest-waiting prescriptions and the orders ready to pack, with their ages", async () => {
    const fn = mockApi();
    await mount();
    expect(callsTo(fn, "/api/admin/prescriptions")[0]![0]).toBe(
      "/api/admin/prescriptions?status=pending&limit=5",
    );
    expect(callsTo(fn, "/api/admin/orders")[0]![0]).toBe("/api/admin/orders?status=confirmed");
    const rx = screen.getByRole("region", { name: /Prescriptions waiting longest, scrollable/ });
    expect(within(rx).getByRole("cell", { name: "Asha Verma" })).toBeInTheDocument();
    // A prescription's name is its patient; an order's is the customer (V3 m9).
    expect(within(rx).getByRole("columnheader", { name: "Patient" })).toBeInTheDocument();
    expect(within(rx).queryByRole("columnheader", { name: "Customer" })).toBeNull();
    expect(within(rx).getByText("2h 05m")).toBeInTheDocument();
    expect(within(rx).getByText("+1")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open queue" })).toHaveAttribute(
      "href",
      "/admin/prescriptions",
    );
    const pack = screen.getByRole("region", { name: /Orders ready to pack, scrollable/ });
    expect(within(pack).getByText("AAR-2026-00050")).toBeInTheDocument();
    expect(within(pack).getByText("Karan Shah")).toBeInTheDocument();
    expect(within(pack).getByRole("columnheader", { name: "Customer" })).toBeInTheDocument();
    expect(within(pack).getByText("12m")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open orders" })).toHaveAttribute(
      "href",
      "/admin/orders?status=confirmed",
    );
  });

  it("an operations user sees no prescriptions table and no request to the prescriptions API", async () => {
    const fn = mockApi();
    await mount(OPERATIONS);
    expect(callsTo(fn, "/api/admin/prescriptions")).toHaveLength(0);
    expect(screen.queryByText("Prescriptions waiting longest")).not.toBeInTheDocument();
    expect(screen.getByText("Ready to pack")).toBeInTheDocument();
    // The count is plain text for them: the page behind it is not theirs to open.
    const cell = screen.getByText("Rx awaiting review").closest("li")!;
    expect(cell).toHaveTextContent("7");
    expect(within(cell).queryByRole("link")).not.toBeInTheDocument();
  });

  it("the pharmacist's count and Review buttons open the review page", async () => {
    mockApi();
    await mount();
    expect(screen.getByText("Rx awaiting review").closest("a")).toHaveAttribute(
      "href",
      "/admin/prescriptions",
    );
    expect(screen.getByRole("link", { name: "Review Asha Verma" })).toHaveAttribute(
      "href",
      `/admin/prescriptions/${"a".repeat(24)}`,
    );
  });

  it("a table whose own request fails shows an error line, not empty headers", async () => {
    const fn = vi.fn(async (url: string) => {
      if (url === "/api/admin/dashboard") return json(200, COUNTS);
      if (url.startsWith("/api/admin/prescriptions?")) return json(500, { error: "server" });
      if (url.startsWith("/api/admin/orders?")) return json(200, { rows: ORDER_ROWS, next: null });
      return json(404, { error: "not_found" });
    });
    vi.stubGlobal("fetch", fn);
    await mount();
    const rx = screen.getByRole("region", { name: "Prescriptions waiting longest" });
    expect(within(rx).getByRole("alert")).toHaveTextContent("could not be loaded");
    expect(within(rx).queryByRole("table")).not.toBeInTheDocument();
    expect(screen.getByText("AAR-2026-00050")).toBeInTheDocument(); // the other table is fine
  });

  it("empty tables say so", async () => {
    const fn = vi.fn(async (url: string) =>
      url === "/api/admin/dashboard" ? json(200, COUNTS) : json(200, { rows: [], next: null }),
    );
    vi.stubGlobal("fetch", fn);
    await mount();
    expect(screen.getByText("No prescriptions waiting.")).toBeInTheDocument();
    expect(screen.getByText("Nothing to pack.")).toBeInTheDocument();
  });
});

describe("Dashboard layout", () => {
  it("gives the tables the whole width when there is no Needs attention panel to sit beside (V3 m14)", async () => {
    mockApi();
    await mount(); // a pharmacist has no queues
    expect(document.querySelector(".dash-grid")).toHaveClass("solo");
    expect(screen.queryByRole("heading", { name: "Needs attention" })).toBeNull();
  });

  it("keeps the two columns for staff who have the Needs attention panel", async () => {
    mockApi();
    await mount(OPERATIONS);
    expect(document.querySelector(".dash-grid")).not.toHaveClass("solo");
    expect(screen.getByRole("heading", { name: "Needs attention" })).toBeInTheDocument();
  });
});

describe("Dashboard: Needs attention", () => {
  it("lists only the non-zero queues, each linking to its anchor on the queues page", async () => {
    mockApi();
    await mount(OPERATIONS);
    const panel = screen.getByRole("region", { name: "Needs attention" });
    const links = within(panel).getAllByRole("link");
    expect(links.map((a) => a.textContent)).toEqual([
      "Payment mismatches2",
      "Refunds blocked1",
      "Failed messages4",
    ]);
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/admin/queues#mismatches",
      "/admin/queues#refundsBlocked",
      "/admin/queues#deadNotifications",
    ]);
    // The real label (D24 Minor 11: this asserted "Unpaid checks", a text the page never had).
    expect(
      within(panel).queryByText(/Unpaid orders that cannot be checked/),
    ).not.toBeInTheDocument();
  });

  it("links every queue count, in the camelCase ids the queues page's sections carry", async () => {
    const all = Object.fromEntries(Object.keys(COUNTS.queues).map((k) => [k, 1]));
    mockApi({ ...COUNTS, queues: all as DashboardCounts["queues"] });
    await mount(OPERATIONS);
    const panel = screen.getByRole("region", { name: "Needs attention" });
    const hrefs = within(panel)
      .getAllByRole("link")
      .map((a) => a.getAttribute("href"));
    expect(hrefs.sort()).toEqual(
      Object.keys(COUNTS.queues)
        .map((k) => `/admin/queues#${k}`)
        .sort(),
    );
    expect(within(panel).getByRole("link", { name: /COD return cash to hand back/ })).toBeVisible();
    expect(within(panel).getByRole("link", { name: /lapsed prescription/ })).toBeVisible();
  });

  it("the queues page is live: the nav shows it to operations", async () => {
    mockApi();
    await mount(OPERATIONS);
    expect(ADMIN_LIVE_PAGES).toContain("/admin/queues");
    expect(screen.getByRole("navigation", { name: "Primary" })).toHaveTextContent("Queues");
  });

  it("says nothing needs attention when every queue is zero", async () => {
    mockApi({
      ...COUNTS,
      queues: { ...COUNTS.queues, mismatches: 0, refundsBlocked: 0, deadNotifications: 0 },
    });
    await mount(OPERATIONS);
    expect(screen.getByText("Nothing needs attention.")).toBeInTheDocument();
  });

  it("is not shown to a role that cannot open the queues", async () => {
    mockApi();
    await mount(PHARMACIST);
    expect(screen.queryByText("Needs attention")).not.toBeInTheDocument();
  });
});

describe("Dashboard refresh", () => {
  it("a window focus refetches once; a timer never does", async () => {
    const fn = mockApi();
    await mount();
    const before = callsTo(fn, "/api/admin/dashboard").length;
    expect(before).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(callsTo(fn, "/api/admin/dashboard")).toHaveLength(before);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await flush();
    expect(callsTo(fn, "/api/admin/dashboard")).toHaveLength(before + 1);
  });

  it("the Refresh button refetches, and is disabled while it loads", async () => {
    const fn = mockApi();
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(screen.getByRole("button", { name: "Refresh" })).toBeDisabled();
    await flush();
    expect(callsTo(fn, "/api/admin/dashboard")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled();
  });

  it("a failed load says so, keeps the last counts and offers Refresh", async () => {
    const fn = mockApi();
    await mount();
    fn.mockImplementation(async () => json(500, { error: "server" }));
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The dashboard could not be loaded: something went wrong on our side. Try again in a moment.",
    );
    expect(screen.getByText("Rx awaiting review").closest("a")).toHaveTextContent("7");
  });

  it("the counts are not busy once they have loaded", async () => {
    mockApi();
    await mount();
    expect(screen.getByRole("list", { name: "Work waiting" })).toHaveAttribute(
      "aria-busy",
      "false",
    );
  });

  it("shows dashes until the first answer, and marks the counts busy", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    await mount();
    expect(screen.getByText("Orders to pack").closest("a")).toHaveTextContent("–");
    expect(screen.getByRole("list", { name: "Work waiting" })).toHaveAttribute("aria-busy", "true");
  });
});
