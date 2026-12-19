import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findClaims } from "../../../tests/helpers/claims";
import {
  mockPathname,
  mockSearchParams,
  routerSpies,
} from "../../../tests/helpers/navigation-mocks";
import type { StaffOrderRow } from "@/server/admin/orders";
import type { StaffCap } from "@/server/admin/permissions";
import { ADMIN_LIVE_PAGES, AdminShell, type StaffMe } from "./admin-shell";
import { ORDER_NUMBER } from "@/lib/audit-record";
import { OrderTable } from "./order-table";

const OPERATIONS: StaffMe = {
  id: "u2",
  displayName: "Ravi Nair",
  role: "operations",
  caps: ["dashboard.read", "orders.read", "orders.act", "queues.act"] satisfies StaffCap[],
  idleMs: 1_800_000,
};

function row(n: number, over: Partial<StaffOrderRow> = {}): StaffOrderRow {
  const number = `AAR-2026-${String(n).padStart(5, "0")}`;
  return {
    number,
    status: "confirmed",
    placedAt: "2026-12-12T07:00:00.000Z", // 2h 05m before the fixed clock
    customerName: `Customer ${n}`,
    itemsLabel: "Minoxidil 5% ×1 +1 more",
    packs: 2,
    payablePaise: 129900,
    method: "prepaid",
    paymentStatus: "paid",
    rxStatus: "approved",
    flags: {
      checkBlocked: false,
      refundBlocked: null,
      codToCollect: false,
      codCollected: false,
      returnOpen: false,
    },
    updatedAt: "2026-12-12T08:00:00.000Z",
    rev: 1,
    ...over,
  };
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
/** Each call to the list answers the next page in `pages` (the last repeats). */
function mockApi(pages: { rows: StaffOrderRow[]; next: string | null }[]) {
  let i = 0;
  const fn = vi.fn(async (url: string) => {
    if (!url.startsWith("/api/admin/orders")) return json(404, { error: "not_found" });
    return json(200, pages[Math.min(i++, pages.length - 1)]);
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
const urls = (fn: ReturnType<typeof mockApi>) => fn.mock.calls.map((c) => c[0] as string);

async function mount(search = "") {
  mockSearchParams.value = new URLSearchParams(search);
  render(
    <AdminShell
      me={OPERATIONS}
      warning={null}
      onSignOut={() => {}}
      onStay={() => {}}
      livePages={ADMIN_LIVE_PAGES}
    >
      <OrderTable />
    </AdminShell>,
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-12T09:05:00Z") });
  mockPathname.value = "/admin/orders";
  routerSpies.replace.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the orders table", () => {
  it("shows the prototype's columns, one row an order, linked to its detail", async () => {
    mockApi([
      {
        rows: [
          row(41),
          row(42, { method: "cod", paymentStatus: "pending", rxStatus: null, status: "placed" }),
        ],
        next: null,
      },
    ]);
    await mount();
    const table = screen.getByRole("table");
    const heads = within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
    expect(heads).toEqual([
      "Order",
      "Customer",
      "Items",
      "Total",
      "Payment",
      "Rx",
      "Status",
      "Age",
    ]);
    const link = within(table).getByRole("link", { name: "AAR-2026-00041" });
    expect(link).toHaveAttribute("href", "/admin/orders/AAR-2026-00041");
    const first = link.closest("tr")!;
    expect(first).toHaveTextContent("Customer 41");
    expect(first).toHaveTextContent("Minoxidil 5% ×1 +1 more");
    expect(first).toHaveTextContent("₹1,299");
    expect(first).toHaveTextContent("Online");
    expect(first).toHaveTextContent("Approved");
    expect(first).toHaveTextContent("Confirmed");
    expect(first).toHaveTextContent("2h 05m");
    const second = within(table).getByRole("link", { name: "AAR-2026-00042" }).closest("tr")!;
    expect(second).toHaveTextContent("COD");
    expect(second).toHaveTextContent("Placed");
    expect(second).toHaveTextContent("–");
    expect(screen.getByText("Showing 2 orders")).toBeInTheDocument();
  });

  it("starts from the filters in the address, as the dashboard's links set them", async () => {
    const fn = mockApi([{ rows: [], next: null }]);
    await mount("status=placed&method=cod&queue=cod_to_collect");
    expect(urls(fn)).toEqual(["/api/admin/orders?status=placed&queue=cod_to_collect&method=cod"]);
    expect(screen.getByRole("button", { name: /Placed/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("Payment")).toHaveValue("cod");
    expect(screen.getByLabelText("Queue")).toHaveValue("cod_to_collect");
  });

  it("puts a changed filter in the address and reloads from the first page", async () => {
    mockApi([{ rows: [row(41)], next: null }]);
    await mount();
    fireEvent.click(screen.getByRole("button", { name: /To pack/ }));
    expect(routerSpies.replace).toHaveBeenLastCalledWith("/admin/orders?status=confirmed", {
      scroll: false,
    });
    fireEvent.change(screen.getByLabelText("Payment"), { target: { value: "prepaid" } });
    expect(routerSpies.replace).toHaveBeenLastCalledWith("/admin/orders?method=prepaid", {
      scroll: false,
    });
  });

  it("offers Online and COD and sends online as prepaid", async () => {
    mockApi([{ rows: [], next: null }]);
    await mount();
    const options = within(screen.getByLabelText("Payment")).getAllByRole("option");
    expect(options.map((o) => [o.textContent, o.getAttribute("value")])).toEqual([
      ["All", ""],
      ["Online", "prepaid"],
      ["COD", "cod"],
    ]);
  });

  it("hints the real order number format, AAR-YYMM-NNNNN, not a year (V3 m4)", async () => {
    mockApi([{ rows: [], next: null }]);
    await mount();
    const hint = screen.getByLabelText("Order number").getAttribute("placeholder")!;
    expect(hint).toMatch(/^AAR-\d{2}(0[1-9]|1[0-2])-\d{5}$/);
    expect(ORDER_NUMBER.test(hint)).toBe(true);
  });

  it("looks up an exact order number, and refuses anything else without asking the server", async () => {
    const fn = mockApi([{ rows: [], next: null }]);
    await mount();
    const box = screen.getByLabelText("Order number");
    fireEvent.change(box, { target: { value: "Karan" } });
    fireEvent.submit(box.closest("form")!);
    expect(
      screen.getByText("Enter the full order number, like AAR-2612-00041."),
    ).toBeInTheDocument();
    expect(routerSpies.replace).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: " aar-2026-00041 " } });
    fireEvent.submit(box.closest("form")!);
    expect(routerSpies.replace).toHaveBeenLastCalledWith("/admin/orders?number=AAR-2026-00041", {
      scroll: false,
    });
    expect(urls(fn)).toHaveLength(1);
  });

  it("loads the next page with the cursor and shows each order once", async () => {
    const fn = mockApi([
      { rows: [row(41), row(42)], next: "1765526400000.aaaaaaaaaaaaaaaaaaaaaaaa" },
      { rows: [row(42), row(43)], next: null },
    ]);
    await mount();
    expect(screen.getAllByRole("link", { name: /AAR-2026/ })).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Load more orders" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(urls(fn)[1]).toBe("/api/admin/orders?after=1765526400000.aaaaaaaaaaaaaaaaaaaaaaaa");
    expect(screen.getAllByRole("link", { name: /AAR-2026/ }).map((a) => a.textContent)).toEqual([
      "AAR-2026-00041",
      "AAR-2026-00042",
      "AAR-2026-00043",
    ]);
    expect(screen.queryByRole("button", { name: "Load more orders" })).toBeNull();
  });

  it("says when nothing matches, and when the list cannot be loaded", async () => {
    mockApi([{ rows: [], next: null }]);
    await mount("status=packed");
    expect(screen.getByText("No orders match.")).toBeInTheDocument();
    vi.unstubAllGlobals();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json(500, { error: "server_error" })),
    );
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The orders could not be loaded: something went wrong on our side. Try again in a moment.",
    );
    expect(screen.queryByText("No orders match.")).toBeNull();
  });

  it("uses no medical claims in its copy", async () => {
    mockApi([{ rows: [row(41)], next: "1.aaaaaaaaaaaaaaaaaaaaaaaa" }]);
    await mount();
    expect(findClaims(document.body.textContent ?? "")).toEqual([]);
  });
});
