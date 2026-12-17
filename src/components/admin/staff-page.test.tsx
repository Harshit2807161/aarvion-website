import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockPathname } from "../../../tests/helpers/navigation-mocks";
import type { AuditRowView } from "@/server/admin/audit-view";
import type { StaffRow } from "@/server/admin/staff";
import { AdminShell, type StaffMe } from "./admin-shell";
import { StaffPage } from "./staff-page";

const ADMIN: StaffMe = {
  id: "u1",
  displayName: "Asha Admin",
  role: "admin",
  caps: ["dashboard.read", "orders.read", "notify.act", "staff.read", "audit.read"],
  idleMs: 1_800_000,
};
const OPERATIONS: StaffMe = {
  ...ADMIN,
  role: "operations",
  caps: ["dashboard.read", "orders.read", "notify.act"],
};

const STAFF: StaffRow[] = [
  {
    id: "s1",
    displayName: "Dr Meera Rao",
    role: "pharmacist",
    pharmacistRegNo: "MH-12345",
    status: "active",
    lastLoginAt: "2026-12-15T04:00:00.000Z" as never,
  },
  {
    id: "s2",
    displayName: "Ravi Nair",
    role: "operations",
    pharmacistRegNo: null,
    status: "suspended",
    lastLoginAt: null,
  },
];
const audit = (n: number, over: Partial<AuditRowView> = {}): AuditRowView => ({
  id: `r${n}`,
  at: "2026-12-15T04:30:00.000Z",
  action: "order.status",
  actor: { name: "Ravi Nair", role: "operations" },
  target: { type: "order", id: "a".repeat(24), label: "AAR-2611-00001" },
  meta: { from: "placed", to: "confirmed" },
  ...over,
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
function mockApi(
  by: (url: URL, init?: RequestInit) => Response = (u) =>
    u.pathname === "/api/admin/staff"
      ? json(200, { rows: STAFF })
      : json(200, { rows: [audit(1), audit(2)], next: null }),
) {
  const fn = vi.fn(async (u: string, init?: RequestInit) => by(new URL(u, "http://x"), init));
  vi.stubGlobal("fetch", fn);
  return fn;
}
async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}
async function mount(ui: React.ReactElement, me: StaffMe = ADMIN) {
  render(
    <AdminShell me={me} warning={null} onSignOut={() => {}} onStay={() => {}}>
      {ui}
    </AdminShell>,
  );
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-15T05:00:00Z") });
  mockPathname.value = "/admin/staff";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the staff table", () => {
  it("has the prototype's columns and no mobile column, and says it is read only", async () => {
    mockApi();
    await mount(<StaffPage />);
    const table = screen.getByRole("region", { name: "Staff, scrollable" });
    const heads = within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
    expect(heads).toEqual(["Name", "Role", "Registration no.", "Status", "Last sign-in"]);
    expect(screen.queryByText(/mobile/i)).toBeNull();
    expect(
      screen.getByText(
        "Read only here. Roles are granted from the command line by an admin, and every change is written to the audit trail.",
      ),
    ).toBeInTheDocument();
    const rows = within(table).getAllByRole("row").slice(1);
    expect(within(rows[0]!).getByText("MH-12345")).toBeInTheDocument();
    expect(within(rows[0]!).getByText("Pharmacist")).toBeInTheDocument();
    expect(within(rows[0]!).getByText("1h 00m ago")).toBeInTheDocument();
    expect(within(rows[1]!).getByText("Suspended")).toBeInTheDocument();
    expect(within(rows[1]!).getByText("Not yet")).toBeInTheDocument();
    expect(screen.getByText("2 staff: 1 pharmacist, 1 operations, 0 admin")).toBeInTheDocument();
  });

  it("shows nothing to a role without staff.read, and asks the API for nothing", async () => {
    const fn = mockApi();
    await mount(<StaffPage />, OPERATIONS);
    expect(screen.getByText("Only an administrator can open the staff list.")).toBeInTheDocument();
    expect(fn).not.toHaveBeenCalled();
  });

  it("says so when the list does not load, and loads again on Try again", async () => {
    let ok = false;
    mockApi((u) =>
      u.pathname === "/api/admin/staff"
        ? ok
          ? json(200, { rows: STAFF })
          : json(500, { error: "server" })
        : json(200, { rows: [], next: null }),
    );
    await mount(<StaffPage />);
    expect(screen.getByRole("alert")).toHaveTextContent(/could not be loaded/);
    ok = true;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await flush();
    expect(screen.getByText("Dr Meera Rao")).toBeInTheDocument();
  });
});

describe("the audit trail", () => {
  it("loads newest first with When, Who, What, Record and the append-only line", async () => {
    mockApi();
    await mount(<StaffPage />);
    const table = screen.getByRole("region", { name: "Audit trail, scrollable" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["When", "Who", "What", "Record"]);
    const first = within(within(table).getAllByRole("row")[1]!);
    expect(first.getByText("Ravi Nair")).toBeInTheDocument();
    expect(first.getByText("Order status changed")).toBeInTheDocument();
    expect(first.getByText("AAR-2611-00001")).toBeInTheDocument();
    expect(first.getByText(/from placed/)).toBeInTheDocument();
    expect(
      screen.getByText("Append-only. Entries cannot be edited or removed here."),
    ).toBeInTheDocument();
  });

  it("sends the chosen action, and a record type with its id", async () => {
    const fn = mockApi();
    await mount(<StaffPage />);
    fireEvent.change(screen.getByLabelText("What"), { target: { value: "refund.requested" } });
    await flush();
    const last = () => new URL(fn.mock.calls.at(-1)![0], "http://x");
    expect(last().pathname).toBe("/api/admin/audit");
    expect(last().searchParams.get("action")).toBe("refund.requested");
    fireEvent.change(screen.getByLabelText("Record type"), { target: { value: "product" } });
    await flush();
    fireEvent.change(screen.getByLabelText("Record id"), { target: { value: " sacuwin-100 " } });
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    await flush();
    expect(last().searchParams.get("targetType")).toBe("product");
    expect(last().searchParams.get("targetId")).toBe("sacuwin-100");
    expect(last().searchParams.get("action")).toBe("refund.requested");
  });

  it("trims and upper-cases a pasted order number before sending it", async () => {
    const fn = mockApi();
    await mount(<StaffPage />);
    fireEvent.change(screen.getByLabelText("Record type"), { target: { value: "order" } });
    await flush();
    fireEvent.change(screen.getByLabelText("Record id"), {
      target: { value: "  aar-2611-00041 " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    await flush();
    expect(new URL(fn.mock.calls.at(-1)![0], "http://x").searchParams.get("targetId")).toBe(
      "AAR-2611-00041",
    );
  });

  it("does not send a record id without a record type, and says to choose one", async () => {
    const fn = mockApi();
    await mount(<StaffPage />);
    const before = fn.mock.calls.length;
    fireEvent.change(screen.getByLabelText("Record id"), { target: { value: "abc" } });
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    await flush();
    expect(screen.getByText("Choose a record type first.")).toBeInTheDocument();
    for (const c of fn.mock.calls.slice(before))
      expect(new URL(c[0], "http://x").searchParams.has("targetId")).toBe(false);
    expect(screen.getByLabelText("Record id")).toHaveValue("abc");
  });

  it("names a payment capture's person on the status row, a system row as System, a removed one as former", async () => {
    mockApi((u) =>
      u.pathname === "/api/admin/staff"
        ? json(200, { rows: [] })
        : json(200, {
            rows: [
              audit(1, { actor: { name: "Ravi Nair", role: "operations" }, via: "payment.paid" }),
              audit(2, { actor: "system" }),
              audit(3, { actor: { name: null, role: "operations" } }),
              audit(4, { actor: { name: null, role: "customer" } }),
            ],
            next: null,
          }),
    );
    await mount(<StaffPage />);
    const rows = within(screen.getByRole("region", { name: "Audit trail, scrollable" }))
      .getAllByRole("row")
      .slice(1);
    expect(rows[0]).toHaveTextContent("Ravi Nair");
    expect(rows[0]).toHaveTextContent("recorded with the payment");
    expect(rows[1]).toHaveTextContent("System");
    expect(rows[2]).toHaveTextContent("Former staff member");
    expect(rows[3]).toHaveTextContent("Customer");
    expect(rows[3]).not.toHaveTextContent("Former staff member");
  });

  it("pages by `before` and appends, and says when nothing matches", async () => {
    const fn = mockApi((u) =>
      u.pathname === "/api/admin/staff"
        ? json(200, { rows: [] })
        : u.searchParams.get("before")
          ? json(200, { rows: [audit(3)], next: null })
          : json(200, { rows: [audit(1), audit(2)], next: "2026-12-15T04:30:00.000Z" }),
    );
    await mount(<StaffPage />);
    fireEvent.click(screen.getByRole("button", { name: "Load older entries" }));
    await flush();
    expect(new URL(fn.mock.calls.at(-1)![0], "http://x").searchParams.get("before")).toBe(
      "2026-12-15T04:30:00.000Z",
    );
    expect(screen.getByText("3 entries, newest first")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load older entries" })).toBeNull();
  });

  it("retries the page that failed, not the first one", async () => {
    let fail = true;
    const fn = mockApi((u) =>
      u.pathname === "/api/admin/staff"
        ? json(200, { rows: [] })
        : u.searchParams.get("before")
          ? fail
            ? json(500, { error: "server" })
            : json(200, { rows: [audit(3)], next: null })
          : json(200, { rows: [audit(1), audit(2)], next: "2026-12-15T04:30:00.000Z" }),
    );
    await mount(<StaffPage />);
    fireEvent.click(screen.getByRole("button", { name: "Load older entries" }));
    await flush();
    fail = false;
    const alert = screen
      .getAllByRole("alert")
      .find((a) => /audit trail/.test(a.textContent ?? ""))!;
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await flush();
    expect(new URL(fn.mock.calls.at(-1)![0], "http://x").searchParams.get("before")).toBe(
      "2026-12-15T04:30:00.000Z",
    );
    expect(screen.getByText("3 entries, newest first")).toBeInTheDocument();
  });

  it("is not asked for without audit.read", async () => {
    const fn = mockApi();
    await mount(<StaffPage />, { ...ADMIN, caps: ["dashboard.read", "staff.read"] });
    expect(fn.mock.calls.map((c) => c[0])).toEqual(["/api/admin/staff"]);
    expect(screen.queryByText("Audit trail")).toBeNull();
  });
});
