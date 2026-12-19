import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findClaims } from "../../../tests/helpers/claims";
import { mockPathname, routerSpies } from "../../../tests/helpers/navigation-mocks";
import type { RxQueueRow } from "@/server/admin/rx-queue";
import { ADMIN_LIVE_PAGES, AdminShell, type StaffMe } from "./admin-shell";
import { RxQueue } from "./rx-queue";

const PHARMACIST: StaffMe = {
  id: "u1",
  displayName: "Dr Meera Rao",
  role: "pharmacist",
  caps: ["dashboard.read", "rx.read", "rx.file", "rx.decide", "orders.read"],
  idleMs: 1_800_000,
};
const OPERATIONS: StaffMe = {
  ...PHARMACIST,
  role: "operations",
  caps: ["dashboard.read", "orders.read", "orders.act", "queues.act"],
};

const row = (n: number, over: Partial<RxQueueRow> = {}): RxQueueRow => ({
  id: `${"a".repeat(23)}${n}`,
  patientName: `Patient ${n}`,
  kind: n % 2 ? "image" : "pdf",
  pages: n % 2 ? 1 : 3,
  uploadedAt: "2026-12-12T06:55:00.000Z", // 2h 05m before the fixed clock
  status: "pending",
  orders: [
    {
      number: `AAR-2026-0004${n}`,
      status: "placed",
      itemsLabel: "x",
      method: "cod",
      needsConfirm: false,
    },
    {
      number: `AAR-2026-0005${n}`,
      status: "placed",
      itemsLabel: "x",
      method: "cod",
      needsConfirm: false,
    },
  ],
  ...over,
});
const PENDING_ROWS = [row(1), row(2), row(3)];

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
function mockApi(by: (url: URL) => Response = () => json(200, { rows: PENDING_ROWS, next: null })) {
  const fn = vi.fn(async (u: string) => by(new URL(u, "http://x")));
  vi.stubGlobal("fetch", fn);
  return fn;
}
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
      <RxQueue />
    </AdminShell>,
  );
  await flush();
}
const bodyRows = () => screen.getAllByRole("row").slice(1);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-12T09:00:00Z") });
  mockPathname.value = "/admin/prescriptions";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the queue", () => {
  it("loads the awaiting tab first and shows the prototype's columns", async () => {
    const fn = mockApi();
    await mount();
    expect(fn.mock.calls[0]![0]).toMatch(/^\/api\/admin\/prescriptions\?status=pending/);
    const heads = screen.getAllByRole("columnheader").map((h) => h.textContent);
    // The name column is the prescription's patient, typed at upload: not the account holder (V3 m9).
    expect(heads).toEqual(["Rx", "Patient", "Order", "File", "Uploaded", "Waiting", "Status"]);
    const first = within(bodyRows()[0]!);
    expect(first.getByText("Patient 1")).toBeInTheDocument();
    expect(first.getByText("+1")).toBeInTheDocument();
    expect(first.getByText("Photo")).toBeInTheDocument();
    expect(first.getByText("2h 05m")).toBeInTheDocument();
    expect(first.getByText("Awaiting review")).toBeInTheDocument();
    expect(within(bodyRows()[1]!).getByText("PDF, 3 pages")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Use the up and down arrow keys to move between rows, Enter to open details.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Awaiting review/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("the Approved and Rejected tabs load their own rows, with no waiting time", async () => {
    const fn = mockApi((u) =>
      json(200, {
        rows: [row(7, { status: u.searchParams.get("status") as "approved" })],
        next: null,
      }),
    );
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Approved" }));
    await flush();
    expect(fn.mock.calls.at(-1)![0]).toMatch(/status=approved/);
    expect(within(bodyRows()[0]!).getAllByText("Approved").length).toBeGreaterThan(0);
    expect(within(bodyRows()[0]!).queryByText("2h 05m")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Rejected" }));
    await flush();
    expect(fn.mock.calls.at(-1)![0]).toMatch(/status=rejected/);
  });

  it("moves with the arrow keys and opens the review with Enter", async () => {
    mockApi();
    await mount();
    const rows = bodyRows();
    expect(rows.map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    rows[0]!.focus();
    fireEvent.keyDown(rows[0]!, { key: "ArrowDown" });
    expect(rows[1]).toHaveFocus();
    expect(rows.map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
    fireEvent.keyDown(rows[1]!, { key: "ArrowUp" });
    expect(rows[0]).toHaveFocus();
    fireEvent.keyDown(rows[0]!, { key: "ArrowUp" });
    expect(rows[0]).toHaveFocus();
    fireEvent.keyDown(rows[2]!, { key: "Enter" });
    expect(routerSpies.push).toHaveBeenCalledWith(`/admin/prescriptions/${PENDING_ROWS[2]!.id}`);
  });

  it("a click on a row opens it; the Rx cell is a real link", async () => {
    mockApi();
    await mount();
    expect(within(bodyRows()[0]!).getByRole("link")).toHaveAttribute(
      "href",
      `/admin/prescriptions/${PENDING_ROWS[0]!.id}`,
    );
    fireEvent.click(within(bodyRows()[1]!).getByText("Patient 2"));
    expect(routerSpies.push).toHaveBeenCalledWith(`/admin/prescriptions/${PENDING_ROWS[1]!.id}`);
  });

  it("loads the next page from the cursor", async () => {
    const fn = mockApi((u) =>
      u.searchParams.get("after")
        ? json(200, { rows: [row(4)], next: null })
        : json(200, { rows: PENDING_ROWS, next: PENDING_ROWS[2]!.id }),
    );
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await flush();
    expect(fn.mock.calls.at(-1)![0]).toContain(`after=${PENDING_ROWS[2]!.id}`);
    expect(bodyRows()).toHaveLength(4);
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
  });

  it("an answer for a tab left behind never replaces the tab shown", async () => {
    let release!: (r: Response) => void;
    mockApi((u) =>
      u.searchParams.get("status") === "pending"
        ? json(200, { rows: PENDING_ROWS, next: null })
        : (new Promise<Response>((r) => (release = r)) as unknown as Response),
    );
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Approved" }));
    fireEvent.click(screen.getByRole("button", { name: /Awaiting review/ }));
    await flush();
    await act(async () =>
      release(json(200, { rows: [row(9, { status: "approved" })], next: null })),
    );
    expect(screen.queryByText("Patient 9")).not.toBeInTheDocument();
    expect(screen.getByText("Patient 1")).toBeInTheDocument();
  });

  it("says when a tab is empty", async () => {
    mockApi(() => json(200, { rows: [], next: null }));
    await mount();
    expect(screen.getByText("No prescriptions waiting.")).toBeInTheDocument();
  });

  it("a 403 (a role without rx.read, by a typed URL) says so, not the connection (D24 Minor 1)", async () => {
    mockApi(() => json(403, { error: "forbidden" }));
    await mount();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The prescriptions could not be loaded: your account does not have access.",
    );
  });

  it("a failed load shows an error and Try again, not an empty table", async () => {
    const fn = mockApi(() => json(500, { error: "server" }));
    await mount();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The prescriptions could not be loaded: something went wrong on our side. Try again in a moment.",
    );
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    fn.mockImplementation(async () => json(200, { rows: PENDING_ROWS, next: null }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await flush();
    expect(bodyRows()).toHaveLength(3);
  });

  it("the operations role never asks for or sees prescriptions", async () => {
    const fn = mockApi();
    await mount(OPERATIONS);
    expect(fn).not.toHaveBeenCalled();
    expect(screen.getByText(/cannot open prescriptions/)).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByText("Patient 1")).not.toBeInTheDocument();
  });

  it("uses no therapeutic claim in its words", async () => {
    mockApi();
    await mount();
    expect(findClaims(document.body.textContent ?? "")).toEqual([]);
  });
});
