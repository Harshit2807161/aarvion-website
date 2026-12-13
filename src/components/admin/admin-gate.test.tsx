import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockPathname } from "../../../tests/helpers/navigation-mocks";
import { ADMIN_SIGNED_OUT_EVENT } from "./admin-api";
import { AdminGate } from "./admin-gate";
import type { StaffCap } from "@/server/admin/permissions";

const MIN = 60_000;
const PHARMACIST = {
  id: "u1",
  displayName: "Dr Meera Rao",
  role: "pharmacist",
  caps: ["dashboard.read", "rx.read", "rx.file", "rx.decide", "orders.read"] as StaffCap[],
  idleMs: 1_800_000,
};
const ADMIN_ME = {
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
  ] as StaffCap[],
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** `me` answers GET /api/admin/me; logout answers 204. */
function mockApi(me: Response | (() => Response)) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/auth/logout") return new Response(null, { status: 204 });
    if (url === "/api/admin/me" && (init?.method ?? "GET") === "GET")
      return typeof me === "function" ? me() : me.clone();
    return json(404, { error: "not_found" });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}
async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function mount() {
  render(
    <AdminGate>
      <p>page body</p>
    </AdminGate>,
  );
  await flush();
}
const callsTo = (fn: ReturnType<typeof mockApi>, url: string) =>
  fn.mock.calls.filter((c) => c[0] === url);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-12T09:00:00Z") });
  mockPathname.value = "/admin";
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("AdminGate: signed out", () => {
  it("401 shows the sign-in panel linking to /login?next=/admin, and no admin UI", async () => {
    mockApi(json(401, { error: "unauthenticated" }));
    await mount();
    expect(screen.getByRole("heading", { name: "Sign in to the staff admin" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /sign in/i })).toHaveAttribute(
      "href",
      "/login?next=%2Fadmin",
    );
    expect(screen.queryByText("page body")).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
  });

  it("sets next to the current admin path", async () => {
    mockPathname.value = "/admin/orders";
    mockApi(json(401, { error: "unauthenticated" }));
    await mount();
    expect(screen.getByRole("link", { name: /sign in/i })).toHaveAttribute(
      "href",
      "/login?next=%2Fadmin%2Forders",
    );
  });

  it("403 says the account has no staff access, and shows no admin UI or page", async () => {
    mockApi(json(403, { error: "forbidden" }));
    await mount();
    expect(screen.getByText("This account has no staff access.")).toBeInTheDocument();
    expect(screen.queryByText("page body")).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    expect(screen.queryByText("Staff")).not.toBeInTheDocument();
  });

  it("an ADMIN_SIGNED_OUT_EVENT replaces the shell with the sign-in panel", async () => {
    mockApi(json(200, PHARMACIST));
    await mount();
    expect(screen.getByText("page body")).toBeInTheDocument();
    await act(async () => {
      window.dispatchEvent(new Event(ADMIN_SIGNED_OUT_EVENT));
    });
    expect(screen.getByRole("heading", { name: "Sign in to the staff admin" })).toBeInTheDocument();
    expect(screen.queryByText("page body")).not.toBeInTheDocument();
  });

  it("a network failure offers a retry and shows nothing else", async () => {
    let up = false;
    mockApi(() => (up ? json(200, PHARMACIST) : json(502, "bad gateway")));
    await mount();
    expect(screen.getByRole("heading", { name: /could not be loaded/i })).toBeInTheDocument();
    expect(screen.queryByText("page body")).not.toBeInTheDocument();
    up = true;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await flush();
    expect(screen.getByText("page body")).toBeInTheDocument();
  });

  it("renders no admin content while it loads", async () => {
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    await mount();
    expect(screen.queryByText("page body")).not.toBeInTheDocument();
    expect(screen.getByText(/loading/i)).toBeInTheDocument();
  });
});

describe("AdminGate: signed in", () => {
  it("lists only the pages that exist (ADMIN_LIVE_PAGES) and renders the page", async () => {
    mockApi(json(200, PHARMACIST));
    await mount();
    const nav = screen.getByRole("navigation", { name: "Primary" });
    // Capability filtering per role is covered in admin-shell.test.tsx with its own live-page list.
    expect([...nav.querySelectorAll("a")].map((a) => a.textContent)).toEqual(["Dashboard"]);
    expect(screen.queryByRole("link", { name: "Products" })).not.toBeInTheDocument();
    expect(screen.getByText("page body")).toBeInTheDocument();
    expect(screen.getByText("Dr Meera Rao")).toBeInTheDocument();
  });

  it("hides unbuilt pages from an admin too", async () => {
    mockApi(json(200, ADMIN_ME));
    await mount();
    expect(screen.queryByRole("link", { name: "Products" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Staff" })).not.toBeInTheDocument();
  });

  it("shows no shell for a reply that is not a staff profile", async () => {
    mockApi(json(200, { hello: "world" }));
    await mount();
    expect(screen.queryByText("page body")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /could not be loaded/i })).toBeInTheDocument();
  });

  it("Sign out posts to /api/auth/logout and shows the sign-in panel", async () => {
    const fn = mockApi(json(200, PHARMACIST));
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await flush();
    expect(callsTo(fn, "/api/auth/logout")).toHaveLength(1);
    expect(callsTo(fn, "/api/auth/logout")[0]![1]).toMatchObject({ method: "POST" });
    expect(screen.getByRole("heading", { name: "Sign in to the staff admin" })).toBeInTheDocument();
    expect(screen.queryByText(/without activity/)).not.toBeInTheDocument();
    expect(screen.queryByText("page body")).not.toBeInTheDocument();
  });
});

describe("AdminGate: idle timeout", () => {
  it("warns at 28 minutes with a 2:00 countdown and two actions", async () => {
    mockApi(json(200, PHARMACIST));
    await mount();
    await tick(28 * MIN - 1000);
    expect(screen.queryByText(/You will be signed out in/)).not.toBeInTheDocument();
    await tick(1000);
    const warning = screen.getByRole("alertdialog");
    expect(warning).toHaveTextContent("You will be signed out in 2:00 because of inactivity.");
    expect(screen.getByRole("button", { name: "Stay signed in" })).toHaveFocus();
    expect(within(warning).getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    await tick(5000);
    expect(warning).toHaveTextContent("1:55");
  });

  it("pointerdown, keydown and wheel at 27 minutes postpone the warning", async () => {
    mockApi(json(200, PHARMACIST));
    await mount();
    for (const fire of [
      () => fireEvent.pointerDown(document.body),
      () => fireEvent.keyDown(document.body, { key: "a" }),
      () => fireEvent.wheel(document.body),
    ]) {
      await tick(27 * MIN);
      fire();
      // 54 minutes in: without the activity the warning would have shown at 28.
      await tick(27 * MIN);
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      fire(); // start the next round from a fresh clock
    }
  });

  it("activity while the warning shows does not dismiss or reset it", async () => {
    const fn = mockApi(json(200, PHARMACIST));
    await mount();
    await tick(28 * MIN);
    fireEvent.pointerDown(document.body);
    fireEvent.keyDown(document.body, { key: "a" });
    await tick(MIN);
    expect(screen.getByRole("alertdialog")).toHaveTextContent("1:00");
    await tick(MIN);
    expect(callsTo(fn, "/api/auth/logout")).toHaveLength(1);
  });

  it("at 30 minutes it signs out and says so", async () => {
    const fn = mockApi(json(200, PHARMACIST));
    await mount();
    await tick(30 * MIN);
    expect(callsTo(fn, "/api/auth/logout")).toHaveLength(1);
    expect(screen.queryByRole("alertdialog", { name: /still there/i })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Sign in to the staff admin" })).toBeInTheDocument();
    expect(
      screen.getByText("You were signed out after 30 minutes without activity."),
    ).toBeInTheDocument();
    expect(screen.queryByText("page body")).not.toBeInTheDocument();
  });

  it("Stay signed in asks the server for the session (sliding it), closes the warning and restarts the clock", async () => {
    const fn = mockApi(json(200, PHARMACIST));
    await mount();
    await tick(28 * MIN);
    fireEvent.click(screen.getByRole("button", { name: "Stay signed in" }));
    await flush();
    expect(callsTo(fn, "/api/admin/me")).toHaveLength(2);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    await tick(2 * MIN + 1000);
    expect(callsTo(fn, "/api/auth/logout")).toHaveLength(0);
    await tick(26 * MIN);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });

  it("Stay signed in on an expired session shows the sign-in panel", async () => {
    let n = 0;
    mockApi(() => (n++ === 0 ? json(200, PHARMACIST) : json(401, { error: "unauthenticated" })));
    await mount();
    await tick(28 * MIN);
    fireEvent.click(screen.getByRole("button", { name: "Stay signed in" }));
    await flush();
    expect(screen.getByRole("heading", { name: "Sign in to the staff admin" })).toBeInTheDocument();
  });

  it("Sign out in the warning signs out at once", async () => {
    const fn = mockApi(json(200, PHARMACIST));
    await mount();
    await tick(28 * MIN);
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Sign out" }),
    );
    await flush();
    expect(callsTo(fn, "/api/auth/logout")).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Sign in to the staff admin" })).toBeInTheDocument();
  });
});
