import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockPathname } from "../../../tests/helpers/navigation-mocks";
import type { StaffEnquiryRow } from "@/server/admin/enquiries";
import { AdminShell, type StaffMe } from "./admin-shell";
import { EnquiriesPanel } from "./enquiries-panel";

const OPERATIONS: StaffMe = {
  id: "u1",
  displayName: "Ravi Nair",
  role: "operations",
  caps: ["dashboard.read", "enquiries.read", "enquiries.act"],
  idleMs: 1_800_000,
};
const READER: StaffMe = { ...OPERATIONS, caps: ["dashboard.read", "enquiries.read"] };
const PHARMACIST: StaffMe = { ...OPERATIONS, role: "pharmacist", caps: ["dashboard.read"] };

const json = (status: number, b: unknown) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
function mockApi(by: (url: URL, init?: RequestInit) => Response | Promise<Response>) {
  const fn = vi.fn(async (u: string, init?: RequestInit) => by(new URL(u, "http://x"), init));
  vi.stubGlobal("fetch", fn);
  return fn;
}
async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}
async function mount(me: StaffMe = OPERATIONS) {
  render(
    <AdminShell me={me} warning={null} onSignOut={() => {}} onStay={() => {}}>
      <EnquiriesPanel />
    </AdminShell>,
  );
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-18T05:00:00Z") });
  mockPathname.value = "/admin/enquiries";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const row = (n: number, over: Partial<StaffEnquiryRow> = {}): StaffEnquiryRow => ({
  id: `${"a".repeat(23)}${n}`,
  rev: 0,
  status: "new",
  name: `Buyer ${n}`,
  phone: "+919876543210",
  email: `buyer${n}@example.com`,
  request: "Forty packs a month.\nFor our clinic.",
  productSlug: "sacuwin-100",
  emailState: "sent",
  createdAt: "2026-12-18T03:00:00.000Z",
  handledAt: null,
  handledBy: null,
  ...over,
});
const rowOf = (name: string) => screen.getByText(name, { selector: "strong" }).closest("tr")!;

describe("the enquiries list", () => {
  it("is closed to a role without enquiries.read", async () => {
    const fn = mockApi(() => json(200, { rows: [], next: null }));
    await mount(PHARMACIST);
    expect(screen.getByText("Your role cannot open enquiries.")).toBeVisible();
    expect(fn).not.toHaveBeenCalled();
  });

  it("shows the buyer, the request with its line breaks, and the inbox email's state", async () => {
    mockApi(() =>
      json(200, {
        rows: [
          row(1),
          row(2, { emailState: "not_sent", phone: null }),
          row(3, { emailState: "failed" }),
          row(4, { emailState: "queued" }),
        ],
        next: null,
      }),
    );
    await mount();
    const one = rowOf("Buyer 1");
    expect(within(one).getByRole("link", { name: "buyer1@example.com" })).toHaveAttribute(
      "href",
      "mailto:buyer1@example.com",
    );
    expect(within(one).getByRole("link", { name: "+91 98765 43210" })).toHaveAttribute(
      "href",
      "tel:+919876543210",
    );
    expect(within(one).getByText("Product: sacuwin-100")).toBeVisible();
    expect(one.querySelector(".enq-text")!.textContent).toBe(
      "Forty packs a month.\nFor our clinic.",
    );
    expect(within(one).getByText("Sent")).toHaveClass("chip", "ok");
    const two = rowOf("Buyer 2");
    expect(within(two).getByText("Not sent")).toHaveClass("danger");
    expect(within(two).getByText(/No email went to the inbox/)).toBeVisible();
    expect(within(two).getByText("removed (privacy request)")).toBeVisible();
    expect(within(rowOf("Buyer 3")).getByText("Failed")).toBeVisible();
    expect(within(rowOf("Buyer 3")).getByText(/The inbox email failed/)).toBeVisible();
    expect(within(rowOf("Buyer 4")).getByText("Waiting to send")).toBeVisible();
    expect(screen.getByText("4 enquiries")).toBeVisible();
  });

  it("asks for handled ones, and pages with Load more", async () => {
    const fn = mockApi((u) =>
      u.searchParams.get("after")
        ? json(200, { rows: [row(2)], next: null })
        : json(200, { rows: [row(1)], next: row(1).id }),
    );
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await flush();
    expect(screen.getByText("2 enquiries")).toBeVisible();
    expect(String(fn.mock.calls.at(-1)![0])).toBe(
      `/api/admin/enquiries?status=new&after=${row(1).id}`,
    );
    fireEvent.click(screen.getByRole("button", { name: "Handled" }));
    await flush();
    expect(String(fn.mock.calls.at(-1)![0])).toBe("/api/admin/enquiries?status=handled");
    expect(screen.getByRole("button", { name: "Handled" })).toHaveAttribute("aria-pressed", "true");
  });

  it.each([
    [403, "The enquiries could not be loaded: your account does not have access.", false],
    [
      500,
      "The enquiries could not be loaded: something went wrong on our side. Try again in a moment.",
      true,
    ],
    [0, "The enquiries could not be loaded. Check your connection and try again.", true],
    [400, "The enquiries could not be loaded (invalid_request).", false],
  ] as const)("words a %i on the read distinctly", async (status, words, retry) => {
    mockApi(() =>
      status === 0
        ? Promise.reject(new TypeError("offline"))
        : json(status, { error: status === 400 ? "invalid_request" : "x" }),
    );
    await mount();
    expect(screen.getByRole("alert")).toHaveTextContent(words);
    expect(screen.queryByRole("button", { name: "Try again" }) !== null).toBe(retry);
  });
});

describe("Mark handled", () => {
  it("sends the rev it read, shows who handled it, and moves focus to the result", async () => {
    const fn = mockApi((_u, init) =>
      init?.method === "POST"
        ? json(200, {
            enquiry: row(1, {
              rev: 1,
              status: "handled",
              handledAt: "2026-12-18T05:00:00.000Z",
              handledBy: "Ravi Nair",
            }),
          })
        : json(200, { rows: [row(1)], next: null }),
    );
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Mark handled for Buyer 1" }));
    await flush();
    const post = fn.mock.calls.find((c) => c[1]?.method === "POST")!;
    expect(post[0]).toBe(`/api/admin/enquiries/${row(1).id}/handled`);
    expect(JSON.parse(String(post[1]!.body))).toEqual({ expectedRev: 0 });
    expect(screen.getByText(/^Handled 18 Dec, 10:30 am by Ravi Nair$/)).toBeVisible();
    expect(screen.getByRole("status")).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent("Marked handled.");
  });

  it("puts the fresh row in place on a stale answer and says why", async () => {
    mockApi((_u, init) =>
      init?.method === "POST"
        ? json(409, {
            error: "stale",
            enquiry: row(1, {
              rev: 1,
              status: "handled",
              handledAt: "2026-12-18T04:00:00.000Z",
              handledBy: "Asha",
            }),
          })
        : json(200, { rows: [row(1)], next: null }),
    );
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Mark handled for Buyer 1" }));
    await flush();
    expect(screen.getByRole("alert")).toHaveFocus();
    expect(screen.getByRole("alert")).toHaveTextContent(/changed this enquiry/);
    expect(screen.getByText(/by Asha$/)).toBeVisible();
  });

  it.each([
    [0, "No answer from the server."],
    [403, "Your role cannot mark enquiries handled."],
    [503, "The server could not mark it handled."],
  ] as const)("words a %i distinctly", async (status, words) => {
    mockApi((_u, init) =>
      init?.method === "POST"
        ? status === 0
          ? Promise.reject(new TypeError("offline"))
          : json(status, { error: "x" })
        : json(200, { rows: [row(1)], next: null }),
    );
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Mark handled for Buyer 1" }));
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent(words);
    expect(screen.getByRole("alert")).toHaveFocus();
  });

  it("is not offered without enquiries.act", async () => {
    mockApi(() => json(200, { rows: [row(1)], next: null }));
    await mount(READER);
    expect(screen.queryByRole("button", { name: /Mark handled/ })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Action" })).toBeNull();
  });
});
