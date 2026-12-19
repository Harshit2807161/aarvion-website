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
    expect(screen.queryByRole("region", { name: "Staff, scrollable" })).toBeNull();
    ok = true;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await flush();
    expect(screen.getByText("Dr Meera Rao")).toBeInTheDocument();
  });

  it("does not show empty staff headers when the list fails, and clears them on a 403", async () => {
    mockApi((u) =>
      u.pathname === "/api/admin/staff"
        ? json(403, { error: "forbidden" })
        : json(200, { rows: [], next: null }),
    );
    await mount(<StaffPage />);
    expect(screen.queryByRole("region", { name: "Staff, scrollable" })).toBeNull();
    expect(screen.getByText("Your account can no longer open the staff list.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("offers Try again after no answer, but not after another refusal, which names its code", async () => {
    let answer: () => Response = () => json(404, { error: "not_found" });
    mockApi((u) =>
      u.pathname === "/api/admin/staff" ? answer() : json(200, { rows: [], next: null }),
    );
    await mount(<StaffPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("The staff list was refused (not_found).");
    expect(screen.queryByText(/check your connection/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    cleanup();
    // A 404 with an HTML body has no code of its own: the status is named instead.
    answer = () => new Response("<html>nope</html>", { status: 404 });
    await mount(<StaffPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("The staff list was refused (404).");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    cleanup();
    answer = () => {
      throw new Error("offline");
    };
    await mount(<StaffPage />);
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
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
    expect(first.getByText(/Placed to Confirmed/)).toBeInTheDocument();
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
    expect(
      screen.getByText("Choose a record type to look this id up in, then press Filter."),
    ).toBeInTheDocument();
    for (const c of fn.mock.calls.slice(before))
      expect(new URL(c[0], "http://x").searchParams.has("targetId")).toBe(false);
    expect(screen.getByLabelText("Record id")).toHaveValue("abc");
  });

  it("takes an order number without a record type chosen: it can only be an order (V3 m2)", async () => {
    const fn = mockApi();
    await mount(<StaffPage />);
    fireEvent.change(screen.getByLabelText("Record id"), { target: { value: "aar-2611-00041" } });
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    await flush();
    const q = new URL(fn.mock.calls.at(-1)![0], "http://x").searchParams;
    expect(q.get("targetType")).toBe("order");
    expect(q.get("targetId")).toBe("AAR-2611-00041");
    expect(screen.getByLabelText("Record type")).toHaveValue("order");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows an audit row's details in words, not as internal keys (V3 m3)", async () => {
    mockApi((u) =>
      u.pathname === "/api/admin/staff"
        ? json(200, { rows: [] })
        : json(200, {
            rows: [
              audit(1, {
                action: "payment.paid",
                meta: { source: "checkout", amountPaise: 27000 },
              }),
            ],
            next: null,
          }),
    );
    await mount(<StaffPage />);
    expect(screen.getByText("Source Checkout · Amount ₹270")).toBeInTheDocument();
    expect(screen.queryByText(/amountPaise/)).toBeNull();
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

  it("checks the id against the record type and sends nothing for a bad one", async () => {
    const fn = mockApi();
    await mount(<StaffPage />);
    const asked = () => fn.mock.calls.filter((c) => c[0].includes("targetId")).length;
    const ask = async (type: string, id: string) => {
      fireEvent.change(screen.getByLabelText("Record id"), { target: { value: "" } });
      fireEvent.change(screen.getByLabelText("Record type"), { target: { value: type } });
      await flush();
      fireEvent.change(screen.getByLabelText("Record id"), { target: { value: id } });
      fireEvent.click(screen.getByRole("button", { name: "Filter" }));
      await flush();
    };
    await ask("order", "41");
    expect(screen.getByText("Enter an order number such as AAR-2026-00041.")).toBeInTheDocument();
    await ask("user", "RX-3201");
    expect(screen.getByText("Enter the record's 24-character id.")).toBeInTheDocument();
    await ask("product", "sacuwin 100");
    expect(screen.getByText(/product's slug/)).toBeInTheDocument();
    expect(asked()).toBe(0);
    await ask("product", " Sacuwin-100 "); // a slug is lower-cased, not refused
    expect(asked()).toBe(1);
    expect(screen.queryByText(/product's slug/)).toBeNull();
  });

  it("shows a 400 as a field error, with no connection message and no Try again", async () => {
    mockApi((u) =>
      u.pathname === "/api/admin/staff"
        ? json(200, { rows: [] })
        : u.searchParams.has("targetId")
          ? json(400, { error: "invalid_request" })
          : json(200, { rows: [audit(1)], next: null }),
    );
    await mount(<StaffPage />);
    fireEvent.change(screen.getByLabelText("Record type"), { target: { value: "order" } });
    await flush();
    fireEvent.change(screen.getByLabelText("Record id"), { target: { value: "AAR-2026-00041" } });
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    await flush();
    expect(
      screen.getByText("That record id is not valid for this record type."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/check your connection/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("clears the rows and says so on a 403, and gives a 404 its own message", async () => {
    let code = 200;
    mockApi((u) =>
      u.pathname === "/api/admin/staff"
        ? json(200, { rows: [] })
        : code === 200
          ? json(200, { rows: [audit(1)], next: null })
          : json(code, { error: code === 403 ? "forbidden" : "not_found" }),
    );
    await mount(<StaffPage />);
    expect(screen.getByText("AAR-2611-00001")).toBeInTheDocument();
    code = 403;
    fireEvent.change(screen.getByLabelText("What"), { target: { value: "auth.login" } });
    await flush();
    expect(
      screen.getByText("Your account can no longer open the audit trail."),
    ).toBeInTheDocument();
    expect(screen.queryByText("AAR-2611-00001")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    code = 404;
    fireEvent.change(screen.getByLabelText("What"), { target: { value: "auth.logout" } });
    await flush();
    expect(screen.getByText("The audit trail was not found. Reload the page.")).toBeInTheDocument();
  });

  it("offers Try again only after no answer or a server error, and shows no empty headers", async () => {
    mockApi((u) =>
      u.pathname === "/api/admin/staff" ? json(200, { rows: [] }) : json(503, { error: "x" }),
    );
    await mount(<StaffPage />);
    expect(screen.getByText(/audit trail could not be loaded/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    expect(screen.queryByRole("region", { name: "Audit trail, scrollable" })).toBeNull();
  });

  it("clears an old alert and the record-type hint when the filter changes", async () => {
    let fail = true;
    mockApi((u) =>
      u.pathname === "/api/admin/staff"
        ? json(200, { rows: [] })
        : fail
          ? json(503, { error: "x" })
          : json(200, { rows: [audit(1)], next: null }),
    );
    await mount(<StaffPage />);
    fireEvent.change(screen.getByLabelText("Record id"), { target: { value: "abc" } });
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    await flush();
    expect(
      screen.getByText("Choose a record type to look this id up in, then press Filter."),
    ).toBeInTheDocument();
    fail = false;
    fireEvent.change(screen.getByLabelText("Record type"), { target: { value: "order" } });
    await flush();
    expect(screen.queryByText("Choose a record type first.")).toBeNull();
    expect(screen.queryByText(/audit trail could not be loaded/)).toBeNull();
  });

  it("shows the year only when the entry is not from this year, and names the record button's purpose", async () => {
    mockApi((u) =>
      u.pathname === "/api/admin/staff"
        ? json(200, { rows: [] })
        : json(200, {
            rows: [audit(1), audit(2, { at: "2025-03-02T04:30:00.000Z", id: "old" })],
            next: null,
          }),
    );
    await mount(<StaffPage />);
    const rows = within(screen.getByRole("region", { name: "Audit trail, scrollable" }))
      .getAllByRole("row")
      .slice(1);
    expect(rows[0]).not.toHaveTextContent(/2026/);
    expect(rows[1]).toHaveTextContent("2 Mar 2025");
    expect(
      within(rows[0]!).getByRole("button", {
        name: /AAR-2611-00001.*Show only this record's entries/,
      }),
    ).toBeInTheDocument();
  });

  it("names the status of a refusal without a code, and offers no Try again for it", async () => {
    mockApi((u) =>
      u.pathname === "/api/admin/staff"
        ? json(200, { rows: [] })
        : new Response("<html>x</html>", { status: 409 }),
    );
    await mount(<StaffPage />);
    expect(screen.getByText("The audit trail was refused (409).")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Audit trail, scrollable" })).toBeNull();
  });

  it("says to wait on a 429, with Try again, and names the category's slug for a bad category id", async () => {
    let limited = true;
    const fn = mockApi((u) =>
      u.pathname === "/api/admin/staff"
        ? json(200, { rows: [] })
        : limited
          ? json(429, { error: "rate_limited" })
          : json(200, { rows: [audit(1)], next: null }),
    );
    await mount(<StaffPage />);
    expect(screen.getByRole("alert")).toHaveTextContent(/Too many requests/);
    expect(screen.queryByText(/was refused/)).toBeNull();
    limited = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    // The alert goes at once (feedback), then the rows arrive.
    expect(screen.queryByText(/Too many requests/)).toBeNull();
    await flush();
    expect(screen.getByText("AAR-2611-00001")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Record type"), { target: { value: "category" } });
    await flush();
    fireEvent.change(screen.getByLabelText("Record id"), { target: { value: "Hair Care" } });
    fireEvent.click(screen.getByRole("button", { name: /^Filter$/ }));
    await flush();
    expect(screen.getByText(/category's slug/)).toBeInTheDocument();
    expect(fn.mock.calls.some((c) => c[0].includes("targetId"))).toBe(false);
  });

  it("is not asked for without audit.read", async () => {
    const fn = mockApi();
    await mount(<StaffPage />, { ...ADMIN, caps: ["dashboard.read", "staff.read"] });
    expect(fn.mock.calls.map((c) => c[0])).toEqual(["/api/admin/staff"]);
    expect(screen.queryByText("Audit trail")).toBeNull();
  });
});
