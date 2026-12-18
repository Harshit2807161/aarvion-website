import { ADMIN_COPY } from "./admin-copy";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockPathname } from "../../../tests/helpers/navigation-mocks";
import {
  ADMIN_LIVE_PAGES,
  AdminShell,
  formatClock,
  hasCap,
  useStaff,
  type StaffMe,
} from "./admin-shell";
import type { StaffCap } from "@/server/admin/permissions";

const PHARMACIST: StaffMe = {
  id: "u1",
  displayName: "Dr Meera Rao",
  role: "pharmacist",
  caps: ["dashboard.read", "rx.read", "rx.file", "rx.decide", "orders.read"],
  idleMs: 1_800_000,
};
const ADMIN_ME: StaffMe = {
  ...PHARMACIST,
  displayName: "Anil Rao",
  role: "admin",
  caps: [
    "dashboard.read",
    "rx.read",
    "orders.read",
    "orders.act",
    "queues.act",
    "products.edit",
    "staff.read",
  ] satisfies StaffCap[],
};

const ALL_PAGES = [
  "/admin",
  "/admin/prescriptions",
  "/admin/orders",
  "/admin/queues",
  "/admin/products",
  "/admin/staff",
  "/admin/notifications",
];

function shell(me: StaffMe, extra: Partial<Parameters<typeof AdminShell>[0]> = {}) {
  const onSignOut = vi.fn();
  const onStay = vi.fn();
  render(
    <AdminShell
      me={me}
      warning={null}
      onSignOut={onSignOut}
      onStay={onStay}
      livePages={ALL_PAGES}
      {...extra}
    >
      <p>page body</p>
    </AdminShell>,
  );
  return { onSignOut, onStay };
}
const navNames = () =>
  [...screen.getByRole("navigation", { name: "Primary" }).querySelectorAll("a")].map(
    (a) => a.textContent,
  );

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-12T09:00:00Z") });
  mockPathname.value = "/admin";
});
afterEach(() => vi.useRealTimers());

describe("AdminShell", () => {
  it("shows a pharmacist Prescriptions but not Products, Staff or Queues", () => {
    shell(PHARMACIST);
    expect(navNames()).toEqual(["Dashboard", "Prescriptions", "Orders"]);
    expect(screen.queryByRole("link", { name: "Products" })).not.toBeInTheDocument();
    expect(screen.getByText("page body")).toBeInTheDocument();
  });

  it("shows an admin every item, in order", () => {
    shell(ADMIN_ME);
    expect(navNames()).toEqual([
      "Dashboard",
      "Prescriptions",
      "Orders",
      "Queues",
      "Products",
      "Staff",
    ]);
  });

  it("has the skip link, the brand, the name and role, Sign out, and no example-data banner", () => {
    shell(PHARMACIST);
    expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute("href", "#main");
    expect(screen.getByText("Staff admin")).toBeInTheDocument();
    expect(screen.getByText("Dr Meera Rao")).toBeInTheDocument();
    expect(screen.getByText("Pharmacist")).toBeInTheDocument();
    expect(screen.queryByText(/example data/i)).not.toBeInTheDocument();
    expect(document.querySelectorAll("main#main")).toHaveLength(1);
  });

  it("names the brand link with its visible text first (WCAG 2.5.3 label in name, H16 m10)", () => {
    shell(PHARMACIST);
    const link = document.querySelector<HTMLAnchorElement>("a.brand")!;
    expect(link).toHaveAttribute("href", "/admin");
    const name = link.getAttribute("aria-label") ?? "";
    expect(name.startsWith(ADMIN_COPY.brandRole)).toBe(true);
    expect(link).toHaveTextContent(ADMIN_COPY.brandRole);
  });

  it("calls onSignOut from the Sign out button", () => {
    const { onSignOut } = shell(PHARMACIST);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it("marks the current page in the nav", () => {
    mockPathname.value = "/admin/orders/AAR-2611-00042";
    shell(ADMIN_ME);
    expect(screen.getByRole("link", { name: "Orders" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Dashboard" })).not.toHaveAttribute("aria-current");
  });

  it("useStaff gives pages the signed-in staff member", () => {
    function Who() {
      return <p>who: {useStaff().displayName}</p>;
    }
    render(
      <AdminShell me={PHARMACIST} warning={null} onSignOut={vi.fn()} onStay={vi.fn()}>
        <Who />
      </AdminShell>,
    );
    expect(screen.getByText("who: Dr Meera Rao")).toBeInTheDocument();
  });

  it("useStaff outside a shell throws", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    function Who() {
      return <p>{useStaff().displayName}</p>;
    }
    expect(() => render(<Who />)).toThrow(/AdminGate/);
    quiet.mockRestore();
  });
});

describe("pages that do not exist yet", () => {
  it("are hidden from the nav until a task lists them in ADMIN_LIVE_PAGES", () => {
    expect(ADMIN_LIVE_PAGES).toEqual([
      "/admin",
      "/admin/prescriptions",
      "/admin/prescriptions/[id]",
      "/admin/orders",
      "/admin/orders/[number]",
      "/admin/products",
      "/admin/staff",
      "/admin/notifications",
      "/admin/queues",
      "/admin/enquiries",
    ]);
    const { onSignOut } = shell(ADMIN_ME, { livePages: undefined });
    expect(navNames()).toEqual([
      "Dashboard",
      "Prescriptions",
      "Orders",
      "Queues",
      "Products",
      "Staff",
    ]);
    expect(onSignOut).not.toHaveBeenCalled();
  });

  it("show Messages to a role with notify.act, linking to the dead notifications", () => {
    shell({ ...ADMIN_ME, caps: [...ADMIN_ME.caps, "notify.act"] });
    expect(screen.getByRole("link", { name: "Messages" })).toHaveAttribute(
      "href",
      "/admin/notifications",
    );
  });

  it("show only when live and allowed: a live page the role lacks stays hidden", () => {
    shell(PHARMACIST, { livePages: ["/admin", "/admin/products", "/admin/orders"] });
    expect(navNames()).toEqual(["Dashboard", "Orders"]);
  });
});

describe("a failed sign-out", () => {
  it("shows an alert with Try again, which signs out again; the button is disabled while in flight", () => {
    const { onSignOut } = shell(PHARMACIST, { signOutFailed: true });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("still signed in");
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it("shows no alert otherwise, and disables Sign out while signing out", () => {
    shell(PHARMACIST, { signingOut: true });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeDisabled();
  });
});

describe("hasCap", () => {
  it("is the server's list: a pharmacist without a registration number has no rx.decide", () => {
    const noReg: StaffMe = { ...PHARMACIST, caps: ["dashboard.read", "rx.read", "rx.file"] };
    expect(hasCap(noReg, "rx.read")).toBe(true);
    expect(hasCap(noReg, "rx.decide")).toBe(false);
  });
});

describe("the idle warning", () => {
  it("renders only while `warning` is set, with a live countdown, focus on Stay signed in and two actions", async () => {
    const until = Date.now() + 120_000;
    const { onStay, onSignOut } = shell(PHARMACIST, { warning: until });
    const warning = screen.getByRole("alertdialog");
    expect(warning).toHaveTextContent("You will be signed out in 2:00 because of inactivity.");
    expect(screen.getByRole("button", { name: "Stay signed in" })).toHaveFocus();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(warning).toHaveTextContent("1:55");
    fireEvent.click(screen.getByRole("button", { name: "Stay signed in" }));
    expect(onStay).toHaveBeenCalledTimes(1);
    fireEvent.click(within(warning).getByRole("button", { name: "Sign out" }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it("is absent when `warning` is null", () => {
    shell(PHARMACIST);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("gives focus back to where it was when the warning closes", () => {
    const { rerender } = render(
      <AdminShell me={PHARMACIST} warning={null} onSignOut={vi.fn()} onStay={vi.fn()}>
        <input aria-label="note" />
      </AdminShell>,
    );
    screen.getByLabelText("note").focus();
    rerender(
      <AdminShell
        me={PHARMACIST}
        warning={Date.now() + 120_000}
        onSignOut={vi.fn()}
        onStay={vi.fn()}
      >
        <input aria-label="note" />
      </AdminShell>,
    );
    expect(screen.getByRole("button", { name: "Stay signed in" })).toHaveFocus();
    rerender(
      <AdminShell me={PHARMACIST} warning={null} onSignOut={vi.fn()} onStay={vi.fn()}>
        <input aria-label="note" />
      </AdminShell>,
    );
    expect(screen.getByLabelText("note")).toHaveFocus();
  });
});

describe("formatClock", () => {
  it.each([
    [120_000, "2:00"],
    [119_001, "2:00"],
    [118_000, "1:58"],
    [61_000, "1:01"],
    [1, "0:01"],
    [0, "0:00"],
    [-5000, "0:00"],
  ])("%i ms is %s", (ms, text) => expect(formatClock(ms)).toBe(text));
});
