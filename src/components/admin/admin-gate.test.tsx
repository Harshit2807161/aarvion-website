import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockPathname } from "../../../tests/helpers/navigation-mocks";
import { ADMIN_SIGNED_OUT_EVENT, adminFetch } from "./admin-api";
import { AdminGate } from "./admin-gate";
import type { StaffCap } from "@/server/admin/permissions";

type Kind = "activity" | "stay" | "signedOut";

// Other tabs, as an in-memory bus: `bus.emit` is a message from another tab; `posted` is what
// this tab sent.
const bus = vi.hoisted(() => ({
  handlers: new Set<(kind: Kind) => void>(),
  posted: [] as string[],
  emit(kind: Kind) {
    [...bus.handlers].forEach((h) => h(kind));
  },
}));
vi.mock("./activity-channel", () => ({
  createActivityChannel: (onMessage: (kind: Kind) => void) => {
    bus.handlers.add(onMessage);
    return {
      post: (kind: string) => bus.posted.push(kind),
      close: () => bus.handlers.delete(onMessage),
    };
  },
}));

// jsdom's events are never `isTrusted`, so the gate tests count every fired event as the person's
// except an auto-repeated key; `activity-event.test.ts` covers the real predicate.
vi.mock("./activity-event", () => ({
  isPersonActivity: (e: Event) => !(e as KeyboardEvent).repeat,
}));

const ALL_PAGES = [
  "/admin",
  "/admin/prescriptions",
  "/admin/orders",
  "/admin/queues",
  "/admin/products",
  "/admin/staff",
];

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
function mockApi(
  me: Response | (() => Response),
  logout: () => Response = () => new Response(null, { status: 204 }),
) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/auth/logout") return logout();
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
    <AdminGate livePages={ALL_PAGES}>
      <p>page body</p>
    </AdminGate>,
  );
  await flush();
}
const callsTo = (fn: ReturnType<typeof mockApi>, url: string) =>
  fn.mock.calls.filter((c) => c[0] === url);

beforeEach(() => {
  bus.handlers.clear();
  bus.posted.length = 0;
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

  it.each([
    [true, "Use the phone number or email on your staff account."],
    [false, "Use the email on your staff account."],
  ])("says what staff sign in with (SMS offered: %s)", async (smsOffered, words) => {
    mockApi(json(401, { error: "unauthenticated" }));
    render(<AdminGate smsOffered={smsOffered}>page body</AdminGate>);
    await flush();
    expect(screen.getByText(words)).toBeInTheDocument();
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
    expect(
      screen.getByRole("heading", {
        name: "The staff admin could not be loaded: something went wrong on our side. Try again in a moment.",
      }),
    ).toBeInTheDocument();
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
  it("shows a pharmacist Prescriptions and not Products, and renders the page", async () => {
    mockApi(json(200, PHARMACIST));
    await mount();
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect([...nav.querySelectorAll("a")].map((a) => a.textContent)).toEqual([
      "Dashboard",
      "Prescriptions",
      "Orders",
    ]);
    expect(screen.queryByRole("link", { name: "Products" })).not.toBeInTheDocument();
    expect(screen.getByText("page body")).toBeInTheDocument();
    expect(screen.getByText("Dr Meera Rao")).toBeInTheDocument();
  });

  it("shows an admin Products and Staff too", async () => {
    mockApi(json(200, ADMIN_ME));
    await mount();
    expect(screen.getByRole("link", { name: "Products" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Staff" })).toBeInTheDocument();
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

describe("AdminGate: sign-out that fails", () => {
  const down = () => new Response("bad gateway", { status: 502 });

  it("keeps the user signed in, says so, and signs out when Try again succeeds", async () => {
    let up = false;
    const fn = mockApi(json(200, PHARMACIST), () =>
      up ? new Response(null, { status: 204 }) : down(),
    );
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent("still signed in");
    expect(screen.getByText("page body")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Sign in to the staff admin" })).toBeNull();
    up = true;
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Try again" }));
    await flush();
    expect(callsTo(fn, "/api/auth/logout")).toHaveLength(2);
    expect(screen.getByRole("heading", { name: "Sign in to the staff admin" })).toBeInTheDocument();
  });

  it("a network failure (status 0) is the same", async () => {
    mockApi(json(200, PHARMACIST), () => {
      throw new TypeError("offline");
    });
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await flush();
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("page body")).toBeInTheDocument();
  });

  it("a 401 means the session was already gone: the sign-in panel", async () => {
    mockApi(json(200, PHARMACIST), () => json(401, { error: "unauthenticated" }));
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await flush();
    expect(screen.getByRole("heading", { name: "Sign in to the staff admin" })).toBeInTheDocument();
  });

  it("shows nothing but the shell until the server answers", async () => {
    mockApi(json(200, PHARMACIST), () => new Response(null, { status: 204 }));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const original = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url === "/api/auth/logout") await gate;
      return original(url, init);
    });
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await flush();
    expect(screen.getByText("page body")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeDisabled();
    release();
    await flush();
    expect(screen.queryByText("page body")).not.toBeInTheDocument();
  });
});

describe("AdminGate: activity in other tabs", () => {
  it("another tab's activity postpones this tab's warning and expiry", async () => {
    const fn = mockApi(json(200, PHARMACIST));
    await mount();
    await tick(27 * MIN);
    act(() => bus.emit("activity"));
    await tick(27 * MIN); // 54 minutes in: this tab alone would have signed out at 30
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(callsTo(fn, "/api/auth/logout")).toHaveLength(0);
    expect(screen.getByText("page body")).toBeInTheDocument();
  });

  it("signs out only when no tab saw activity for the whole window", async () => {
    const fn = mockApi(json(200, PHARMACIST));
    await mount();
    await tick(10 * MIN);
    act(() => bus.emit("activity"));
    await tick(30 * MIN);
    expect(callsTo(fn, "/api/auth/logout")).toHaveLength(1);
    expect(screen.getByText(/30 minutes without activity/)).toBeInTheDocument();
  });

  it("activity elsewhere closes this tab's warning and restarts its clock", async () => {
    const fn = mockApi(json(200, PHARMACIST));
    await mount();
    await tick(28 * MIN);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    act(() => bus.emit("activity"));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    await tick(29 * MIN);
    expect(callsTo(fn, "/api/auth/logout")).toHaveLength(0);
  });

  it("Stay signed in in another tab closes this tab's warning too", async () => {
    mockApi(json(200, PHARMACIST));
    await mount();
    await tick(28 * MIN);
    act(() => bus.emit("stay"));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("tells the other tabs about local activity, at most every few seconds, and about Stay", async () => {
    mockApi(json(200, PHARMACIST));
    await mount();
    bus.posted.length = 0; // the sign-in itself posts activity (tested below)
    fireEvent.pointerDown(document.body);
    fireEvent.keyDown(document.body, { key: "a" });
    fireEvent.wheel(document.body);
    expect(bus.posted).toEqual(["activity"]);
    await tick(6000);
    fireEvent.keyDown(document.body, { key: "a" });
    expect(bus.posted).toEqual(["activity", "activity"]);
    await tick(28 * MIN);
    fireEvent.pointerDown(document.body); // the warning shows: not activity, not posted
    expect(bus.posted).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Stay signed in" }));
    await flush();
    expect(bus.posted.at(-1)).toBe("stay");
  });
});

describe("AdminGate: sign-out and new tabs across tabs", () => {
  it("a confirmed sign-out in another tab drops this tab's admin UI and shows the signed-out panel", async () => {
    mockApi(json(200, PHARMACIST));
    await mount();
    expect(screen.getByText("page body")).toBeInTheDocument();
    act(() => bus.emit("signedOut"));
    expect(screen.getByRole("heading", { name: "Sign in to the staff admin" })).toBeInTheDocument();
    expect(screen.queryByText("page body")).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    expect(screen.queryByText(/without activity/)).not.toBeInTheDocument();
  });

  it("the same message closes an open idle warning", async () => {
    mockApi(json(200, PHARMACIST));
    await mount();
    await tick(28 * MIN);
    act(() => bus.emit("signedOut"));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Sign in to the staff admin" })).toBeInTheDocument();
  });

  it("posts signedOut after a confirmed manual sign-out, and not after a failed one", async () => {
    let ok = false;
    mockApi(json(200, PHARMACIST), () =>
      ok ? new Response(null, { status: 204 }) : new Response("x", { status: 502 }),
    );
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await flush();
    expect(bus.posted).not.toContain("signedOut");
    ok = true;
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Try again" }));
    await flush();
    expect(bus.posted.at(-1)).toBe("signedOut");
  });

  it("opening a tab counts as activity once /me succeeds, and not when it fails", async () => {
    mockApi(json(200, PHARMACIST));
    await mount();
    expect(bus.posted).toEqual(["activity"]);
    bus.posted.length = 0;
    vi.unstubAllGlobals();
    mockApi(json(403, { error: "forbidden" }));
    render(
      <AdminGate>
        <p>other</p>
      </AdminGate>,
    );
    await flush();
    expect(bus.posted).toEqual([]);
  });

  it("the idle warning's Sign out is disabled while the sign-out is in flight", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fn = vi.fn(async (url: string) => {
      if (url === "/api/auth/logout") {
        await gate;
        return new Response(null, { status: 204 });
      }
      return json(200, PHARMACIST);
    });
    vi.stubGlobal("fetch", fn);
    await mount();
    await tick(28 * MIN);
    const btn = within(screen.getByRole("alertdialog")).getByRole("button", { name: "Sign out" });
    fireEvent.click(btn);
    await flush();
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(callsTo(fn as never, "/api/auth/logout")).toHaveLength(1);
    release();
    await flush();
  });

  it("Stay signed in is disabled too while that sign-out is in flight, and focus lands on the dialog", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fn = vi.fn(async (url: string) => {
      if (url === "/api/auth/logout") {
        await gate;
        return new Response("x", { status: 502 });
      }
      return json(200, PHARMACIST);
    });
    vi.stubGlobal("fetch", fn);
    await mount();
    await tick(28 * MIN);
    const dialog = screen.getByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign out" }));
    await flush();
    const stay = within(dialog).getByRole("button", { name: "Stay signed in" });
    expect(stay).toBeDisabled();
    expect(dialog).toHaveFocus();
    release();
    await flush();
    // The sign-out failed: both buttons work again, so the user can try either.
    expect(stay).toBeEnabled();
    expect(within(dialog).getByRole("button", { name: "Sign out" })).toBeEnabled();
  });
});

describe("AdminGate: other tabs learn of every sign-out", () => {
  it("idle expiry posts signedOut", async () => {
    mockApi(json(200, PHARMACIST));
    await mount();
    bus.posted.length = 0;
    await tick(30 * MIN);
    expect(screen.getByText(/signed out after 30 minutes/)).toBeInTheDocument();
    expect(bus.posted).toContain("signedOut");
  });

  it("a 401 from any admin call posts signedOut once, however many 401s follow", async () => {
    mockApi(json(200, PHARMACIST));
    await mount();
    bus.posted.length = 0;
    act(() => {
      window.dispatchEvent(new Event(ADMIN_SIGNED_OUT_EVENT));
      window.dispatchEvent(new Event(ADMIN_SIGNED_OUT_EVENT));
    });
    expect(screen.getByRole("heading", { name: "Sign in to the staff admin" })).toBeInTheDocument();
    expect(bus.posted.filter((k) => k === "signedOut")).toHaveLength(1);
  });

  it("a signedOut heard from another tab is not echoed back", async () => {
    mockApi(json(200, PHARMACIST));
    await mount();
    bus.posted.length = 0;
    act(() => bus.emit("signedOut"));
    expect(bus.posted).toEqual([]);
  });
});

describe("AdminGate: unknown role", () => {
  it("is not a staff profile", async () => {
    mockApi(json(200, { ...PHARMACIST, role: "wizard" }));
    await mount();
    expect(screen.queryByText("page body")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /could not be loaded/i })).toBeInTheDocument();
  });
});

// D24 I1: the server's idle window slides only on a request, and admin pages make none while
// someone reads or types. Activity therefore sends one /me once the last answer is over five
// minutes old, so the server's clock follows the person the client's clock follows.
describe("AdminGate: activity keeps the server session alive", () => {
  it("activity 26 minutes after the last request sends one /me, then none for five minutes", async () => {
    const fn = mockApi(json(200, PHARMACIST));
    await mount();
    await tick(26 * MIN);
    fireEvent.pointerDown(document.body);
    await flush();
    expect(callsTo(fn, "/api/admin/me")).toHaveLength(2);
    fireEvent.keyDown(document.body, { key: "a" });
    await tick(4 * MIN);
    fireEvent.wheel(document.body);
    await flush();
    expect(callsTo(fn, "/api/admin/me")).toHaveLength(2);
    await tick(MIN + 1000);
    fireEvent.keyDown(document.body, { key: "a" });
    await flush();
    expect(callsTo(fn, "/api/admin/me")).toHaveLength(3);
  });

  it("sends nothing without activity, or within five minutes of the last request", async () => {
    const fn = mockApi(json(200, PHARMACIST));
    await mount();
    await tick(4 * MIN);
    fireEvent.keyDown(document.body, { key: "a" });
    await flush();
    expect(callsTo(fn, "/api/admin/me")).toHaveLength(1);
    await tick(23 * MIN);
    expect(callsTo(fn, "/api/admin/me")).toHaveLength(1);
  });

  it("any admin request counts as the last one", async () => {
    const fn = mockApi(json(200, PHARMACIST));
    await mount();
    await tick(4 * MIN);
    await act(async () => {
      await adminFetch("/api/admin/orders"); // a page's own read (404 here: still an answer)
    });
    await tick(4 * MIN);
    fireEvent.pointerDown(document.body);
    await flush();
    expect(callsTo(fn, "/api/admin/me")).toHaveLength(1);
  });

  it("sends one at a time, and none while the idle warning shows", async () => {
    let release: (r: Response) => void = () => {};
    let n = 0;
    const fn = vi.fn(async (url: string) => {
      if (url !== "/api/admin/me") return json(404, { error: "not_found" });
      if (n++ === 0) return json(200, PHARMACIST);
      return new Promise<Response>((r) => (release = r));
    });
    vi.stubGlobal("fetch", fn);
    await mount();
    await tick(6 * MIN);
    fireEvent.pointerDown(document.body);
    fireEvent.keyDown(document.body, { key: "a" });
    await flush();
    expect(fn.mock.calls.filter((c) => c[0] === "/api/admin/me")).toHaveLength(2);
    release(json(200, PHARMACIST));
    await flush();
    await tick(28 * MIN);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    await flush();
    expect(fn.mock.calls.filter((c) => c[0] === "/api/admin/me")).toHaveLength(2);
  });

  it("a held or stuck key (OS key repeat) is not activity: no /me, and the warning shows at 28 (re-review N1)", async () => {
    const fn = mockApi(json(200, PHARMACIST));
    await mount();
    for (let m = 1; m < 28; m++) {
      await tick(MIN);
      fireEvent.keyDown(document.body, { key: "a", repeat: true });
    }
    await tick(MIN);
    expect(callsTo(fn, "/api/admin/me")).toHaveLength(1);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });

  it("a keep-alive that finds the session gone shows the sign-in panel", async () => {
    let n = 0;
    mockApi(() => (n++ === 0 ? json(200, PHARMACIST) : json(401, { error: "unauthenticated" })));
    await mount();
    await tick(10 * MIN);
    fireEvent.keyDown(document.body, { key: "a" });
    await flush();
    expect(screen.getByRole("heading", { name: "Sign in to the staff admin" })).toBeInTheDocument();
    expect(screen.queryByText("page body")).not.toBeInTheDocument();
  });
});

// D14 C2 / D15 carry: a tab whose /me is still in flight when another tab signs out must not
// show the admin when that /me answers.
describe("AdminGate: a sign-out heard while loading", () => {
  it("wins over a /me that answers afterwards", async () => {
    let release: (r: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((r) => (release = r))),
    );
    await mount();
    act(() => bus.emit("signedOut"));
    release(json(200, PHARMACIST));
    await flush();
    expect(screen.queryByText("page body")).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Sign in to the staff admin" })).toBeInTheDocument();
  });
});
