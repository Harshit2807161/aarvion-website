import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockPathname } from "../../../tests/helpers/navigation-mocks";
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

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
function mockApi(
  by: (url: URL, init?: RequestInit) => Response = (u) =>
    u.pathname === "/api/admin/staff"
      ? json(200, { rows: STAFF })
      : json(200, { rows: [], next: null }),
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
