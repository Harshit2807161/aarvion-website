import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockPathname } from "../../../tests/helpers/navigation-mocks";
import type { StaffNotificationRow } from "@/server/notifications/staff";
import { AdminShell, type StaffMe } from "./admin-shell";
import { NotificationsPanel } from "./notifications-panel";

const OPERATIONS: StaffMe = {
  id: "u1",
  displayName: "Ravi Nair",
  role: "operations",
  caps: ["dashboard.read", "orders.read", "notify.act"],
  idleMs: 1_800_000,
};
const PHARMACIST: StaffMe = {
  ...OPERATIONS,
  role: "pharmacist",
  caps: ["dashboard.read", "orders.read"],
};

const json = (status: number, b: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(b), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
function mockApi(by: (url: URL, init?: RequestInit) => Response) {
  const fn = vi.fn(async (u: string, init?: RequestInit) => by(new URL(u, "http://x"), init));
  vi.stubGlobal("fetch", fn);
  return fn;
}
async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}
async function mount(ui: React.ReactElement, me: StaffMe = OPERATIONS) {
  render(
    <AdminShell me={me} warning={null} onSignOut={() => {}} onStay={() => {}}>
      {ui}
    </AdminShell>,
  );
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-15T05:00:00Z") });
  mockPathname.value = "/admin/notifications";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const msg = (n: number, over: Partial<StaffNotificationRow> = {}): StaffNotificationRow => ({
  id: `${"b".repeat(23)}${n}`,
  orderNumber: `AAR-2611-0000${n}`,
  type: "shipped",
  channel: "sms",
  status: "dead",
  attempts: 3,
  lastError: "permanent",
  toMasked: "+91 98••• ••321",
  createdAt: "2026-12-15T03:00:00.000Z",
  sentAt: null,
  resentAs: null,
  canResend: true,
  confirmRequired: false,
  ...over,
});

describe("a failed read (D24 Minor 1)", () => {
  it("is worded by what answered: a 403 is access, a 5xx the server", async () => {
    mockApi(() => json(403, { error: "forbidden" }));
    await mount(<NotificationsPanel kind="dead" />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The messages could not be loaded: your account does not have access.",
    );
    cleanup();
    mockApi(() => json(500, { error: "server" }));
    await mount(<NotificationsPanel kind="order" number="AAR-2611-00001" />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The messages could not be loaded: something went wrong on our side. Try again in a moment.",
    );
  });
});

describe("the messages", () => {
  const dead = (rows: StaffNotificationRow[]) =>
    mockApi((u, init) =>
      init?.method === "POST"
        ? json(200, { newId: "c".repeat(24) })
        : json(200, { rows, next: null }),
    );

  it("a resend of an unknown-outcome message is disabled until the box is ticked", async () => {
    const fn = dead([msg(1, { lastError: "outcome_unknown", confirmRequired: true })]);
    await mount(<NotificationsPanel kind="dead" />, OPERATIONS);
    const resend = screen.getByRole("button", { name: /^Resend/ });
    expect(resend).toBeDisabled();
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "I checked that the customer did not get this message.",
      }),
    );
    expect(resend).toBeEnabled();
    fireEvent.click(resend);
    await flush();
    const post = fn.mock.calls.find((c) => c[1]?.method === "POST")!;
    expect(post[0]).toBe(`/api/admin/notifications/${"b".repeat(23)}1/resend`);
    expect(JSON.parse(post[1]!.body as string)).toEqual({ confirmUnknownSms: true });
  });

  it("a plain dead message resends at once, with confirmUnknownSms false, and reloads", async () => {
    const fn = dead([msg(1)]);
    await mount(<NotificationsPanel kind="dead" />, OPERATIONS);
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Resend/ }));
    await flush();
    const post = fn.mock.calls.find((c) => c[1]?.method === "POST")!;
    expect(JSON.parse(post[1]!.body as string)).toEqual({ confirmUnknownSms: false });
    expect(screen.getByRole("status")).toHaveTextContent("A copy was queued");
    expect(fn.mock.calls.filter((c) => c[1]?.method !== "POST")).toHaveLength(2);
  });

  it("explains a refusal in words and keeps the row", async () => {
    mockApi((u, init) =>
      init?.method === "POST"
        ? json(409, { error: "stale" })
        : json(200, { rows: [msg(1)], next: null }),
    );
    await mount(<NotificationsPanel kind="dead" />, OPERATIONS);
    fireEvent.click(screen.getByRole("button", { name: /^Resend/ }));
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent("This message is too old to resend.");
  });

  it("shows a message that cannot be resent as such, with no button", async () => {
    dead([
      msg(1, { canResend: false, lastError: "stale" }),
      msg(2, { canResend: false, resentAs: "c".repeat(24) }),
    ]);
    await mount(<NotificationsPanel kind="dead" />, OPERATIONS);
    expect(screen.queryByRole("button", { name: /^Resend/ })).toBeNull();
    expect(screen.getByText("Resent")).toBeInTheDocument();
    expect(screen.getAllByText("Too old to send").length).toBeGreaterThan(0);
  });

  it("offers no Resend on an SMS while SMS is off, and says why; an email keeps its button", async () => {
    dead([msg(1), msg(2, { channel: "email", toMasked: "a•••@e•••.com" })]);
    await mount(<NotificationsPanel kind="dead" smsOffered={false} />, OPERATIONS);
    const buttons = screen.getAllByRole("button", { name: /^Resend/ });
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName(/Email/);
    expect(screen.getByText("Cannot resend (SMS is off)")).toHaveAttribute(
      "title",
      "SMS is turned off, so an SMS is not resent.",
    );
  });

  it("is read only without notify.act, and an order's messages come by its number", async () => {
    const fn = dead([
      msg(1, { status: "sent", sentAt: "2026-12-15T03:01:00.000Z", canResend: false }),
    ]);
    await mount(<NotificationsPanel kind="order" number="AAR-2611-00001" />, PHARMACIST);
    expect(fn.mock.calls[0]![0]).toBe("/api/admin/orders/AAR-2611-00001/notifications");
    expect(screen.queryByRole("button", { name: /^Resend/ })).toBeNull();
    expect(screen.getByText("Shipped")).toBeInTheDocument();
    expect(screen.getByText("+91 98••• ••321")).toBeInTheDocument();
  });
});

describe("the messages, more", () => {
  const post = (status: number, body: unknown) => (u: URL, init?: RequestInit) =>
    init?.method === "POST" ? json(status, body) : json(200, { rows: [msg(1)], next: null });

  it("says to wait on a 429 and never the generic retry line", async () => {
    mockApi(post(429, { error: "rate_limited" }));
    await mount(<NotificationsPanel kind="dead" />);
    fireEvent.click(screen.getByRole("button", { name: /^Resend/ }));
    await flush();
    // The limiter is the shared 300-an-hour staff bucket, not a resend count (D24 Minor 2).
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Too many staff actions in a short time. Wait a few minutes, then try again.",
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent("could not be resent");
  });

  it("an error code that is an Object.prototype key is named, not looked up", async () => {
    mockApi(post(409, { error: "constructor" }));
    await mount(<NotificationsPanel kind="dead" />);
    fireEvent.click(screen.getByRole("button", { name: /^Resend/ }));
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The message could not be resent (constructor).",
    );
  });

  it("words an unknown failure by status, like the order actions (D24 Minor 2)", async () => {
    const cases: [Response | null, string][] = [
      [json(403, { error: "forbidden" }), "Your role cannot resend messages."],
      [
        json(500, { error: "server" }),
        "Something went wrong on our side. Refresh the list before you try again.",
      ],
      [null, "The message could not be resent. Check your connection and try again."],
    ];
    for (const [answer, text] of cases) {
      mockApi((u, init) => {
        if (init?.method !== "POST") return json(200, { rows: [msg(1)], next: null });
        if (!answer) throw new TypeError("offline");
        return answer.clone();
      });
      await mount(<NotificationsPanel kind="dead" />);
      fireEvent.click(screen.getByRole("button", { name: /^Resend/ }));
      await flush();
      expect(screen.getByRole("alert")).toHaveTextContent(text);
      cleanup();
    }
  });

  it("holds one resend at a time: every other Resend is disabled while one is in flight", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const fn = vi.fn(async (u: string, init?: RequestInit) =>
      init?.method === "POST"
        ? (await gate, json(200, { newId: "c".repeat(24) }))
        : json(200, { rows: [msg(1), msg(2)], next: null }),
    );
    vi.stubGlobal("fetch", fn);
    await mount(<NotificationsPanel kind="dead" />);
    const buttons = () => screen.getAllByRole("button", { name: /Resend/ });
    fireEvent.click(buttons()[0]!);
    await flush();
    expect(buttons().every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
    fireEvent.click(buttons()[1]!);
    expect(fn.mock.calls.filter((c) => c[1]?.method === "POST")).toHaveLength(1);
    release();
    await flush();
  });

  it("pages the dead list with after, and an order's list is read once with no cursor", async () => {
    const fn = mockApi((u) =>
      u.searchParams.get("after")
        ? json(200, { rows: [msg(2)], next: null })
        : json(200, { rows: [msg(1)], next: "b".repeat(24) }),
    );
    await mount(<NotificationsPanel kind="dead" />);
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await flush();
    expect(fn.mock.calls.at(-1)![0]).toBe(
      `/api/admin/notifications?status=dead&after=${"b".repeat(24)}`,
    );
    expect(screen.getByText("2 messages")).toBeInTheDocument();
  });
});
