import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findClaims } from "../../../tests/helpers/claims";
import { mockPathname } from "../../../tests/helpers/navigation-mocks";
import type { StaffOrderRow } from "@/server/admin/orders";
import type { StaffCap } from "@/server/admin/permissions";
import { AdminShell, type StaffMe } from "./admin-shell";
import { QUEUE_KEYS } from "./dashboard";
import { Queues } from "./queues";

const OPERATIONS: StaffMe = {
  id: "u2",
  displayName: "Ravi Nair",
  role: "operations",
  caps: [
    "dashboard.read",
    "orders.read",
    "orders.act",
    "queues.act",
    "returns.act",
    "notify.act",
  ] satisfies StaffCap[],
  idleMs: 1_800_000,
};
const ADMIN: StaffMe = { ...OPERATIONS, role: "admin", displayName: "Asha Admin" };
const PHARMACIST: StaffMe = {
  ...OPERATIONS,
  role: "pharmacist",
  caps: ["dashboard.read", "rx.read", "rx.file", "rx.decide", "orders.read"],
};

const NO_FLAGS = {
  checkBlocked: false,
  refundBlocked: null,
  codToCollect: false,
  codCollected: false,
  returnOpen: false,
};
function row(n: number, over: Partial<StaffOrderRow> = {}): StaffOrderRow {
  return {
    number: `AAR-2026-${String(n).padStart(5, "0")}`,
    status: "delivered",
    placedAt: "2026-12-10T07:00:00.000Z",
    customerName: `Customer ${n}`,
    itemsLabel: "Minoxidil 5% ×1",
    packs: 1,
    payablePaise: 129900,
    method: "prepaid",
    paymentStatus: "paid",
    rxStatus: null,
    flags: NO_FLAGS,
    updatedAt: "2026-12-12T07:00:00.000Z", // 2h 05m before the fixed clock
    rev: n + 10,
    ...over,
  };
}

const QUEUES: Record<string, StaffOrderRow[]> = {
  check_blocked: [
    row(1, {
      status: "pending_payment",
      paymentStatus: "pending",
      flags: { ...NO_FLAGS, checkBlocked: true },
    }),
  ],
  refund_blocked: [
    row(2, {
      status: "cancelled",
      paymentStatus: "refund_pending",
      flags: { ...NO_FLAGS, refundBlocked: "rejected" },
    }),
    row(3, {
      status: "cancelled",
      paymentStatus: "refund_pending",
      flags: { ...NO_FLAGS, refundBlocked: "already_refunded" },
    }),
  ],
  cod_to_collect: [
    row(4, { method: "cod", paymentStatus: "pending", flags: { ...NO_FLAGS, codToCollect: true } }),
  ],
  return_open: [
    row(5, { flags: { ...NO_FLAGS, returnOpen: true } }),
    row(6, { method: "cod", flags: { ...NO_FLAGS, returnOpen: true } }),
  ],
  returns_cash_due: [row(7, { method: "cod" })],
  rx_lapsed: [row(8, { status: "confirmed", rxStatus: "expired" })],
};
const MISMATCHES = {
  rows: [
    {
      orderNumber: "AAR-2026-00009",
      orderId: "a".repeat(24),
      paymentId: "pay_Mism4tch01",
      reason: "amount",
      source: "webhook",
      amountPaise: 50000,
      expectedPaise: 129900,
      at: "2026-12-12T07:00:00.000Z",
    },
  ],
  truncated: false,
};
/** The dashboard's counts: exact, so they can differ from the rows one page shows. */
const COUNTS = {
  mismatches: 1,
  checkBlocked: 1,
  refundsBlocked: 57,
  codToCollect: 1,
  returnsOpen: 2,
  returnsCashDue: 1,
  rxLapsed: 1,
  deadNotifications: 3,
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type Answer = { status: number; body: unknown };
/** Reads answer from the fixtures; a POST answers `post` (default 200 `{}`). */
function mockApi(post: (url: string, body: unknown) => Answer = () => ({ status: 200, body: {} })) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const a = post(url, JSON.parse(String(init.body)));
      return json(a.status, a.body);
    }
    if (url === "/api/admin/queues/mismatches") return json(200, MISMATCHES);
    if (url === "/api/admin/dashboard") return json(200, { queues: COUNTS });
    const q = new URL(url, "http://x").searchParams.get("queue");
    if (q && QUEUES[q]) return json(200, { rows: QUEUES[q], next: null });
    return json(404, { error: "not_found" });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
type Fn = ReturnType<typeof mockApi>;
const posts = (fn: Fn) =>
  fn.mock.calls
    .filter((c) => c[1]?.method === "POST")
    .map((c) => ({ url: c[0] as string, body: JSON.parse(String(c[1]!.body)) as unknown }));
const gets = (fn: Fn, part: string) =>
  fn.mock.calls.filter((c) => c[1]?.method !== "POST" && (c[0] as string).includes(part)).length;

const flush = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });

async function mount(me: StaffMe = OPERATIONS) {
  render(
    <AdminShell me={me} warning={null} onSignOut={() => {}} onStay={() => {}}>
      <Queues />
    </AdminShell>,
  );
  await flush();
}
const section = (id: string) => document.getElementById(id)!;
const rowOf = (id: string, n: number) =>
  within(section(id))
    .getByRole("link", { name: `AAR-2026-${String(n).padStart(5, "0")}` })
    .closest("tr")!;
async function click(el: HTMLElement) {
  fireEvent.click(el);
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-12T09:05:00Z") });
  mockPathname.value = "/admin/queues";
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the queues page", () => {
  it("has one section per dashboard queue, under the dashboard's ids, each with its rows", async () => {
    mockApi();
    await mount();
    expect(screen.getByRole("heading", { level: 1, name: "Queues" })).toBeInTheDocument();
    const expected: Record<(typeof QUEUE_KEYS)[number], number[]> = {
      mismatches: [9],
      checkBlocked: [1],
      refundsBlocked: [2, 3],
      codToCollect: [4],
      returnsOpen: [5, 6],
      returnsCashDue: [7],
      rxLapsed: [8],
      deadNotifications: [],
    };
    for (const k of QUEUE_KEYS) {
      expect(section(k), k).toBeInTheDocument();
      for (const n of expected[k]) expect(rowOf(k, n)).toBeInTheDocument();
    }
    expect(rowOf("mismatches", 9)).toHaveTextContent("pay_Mism4tch01");
    expect(rowOf("mismatches", 9)).toHaveTextContent("Different amount");
    expect(rowOf("refundsBlocked", 2)).toHaveTextContent(/refused the refund/i);
    expect(rowOf("rxLapsed", 8)).toHaveTextContent("Expired");
    expect(section("rxLapsed")).toHaveTextContent(/Prescription query/);
    // Failed messages: the count and a link to their own page, no list here.
    expect(section("deadNotifications")).toHaveTextContent("3");
    expect(
      within(section("deadNotifications")).getByRole("link", { name: "See failed messages" }),
    ).toHaveAttribute("href", "/admin/notifications");
    expect(within(section("deadNotifications")).queryByRole("table")).toBeNull();
  });

  it("says each mismatch reason in words", async () => {
    const one = MISMATCHES.rows[0]!;
    const rows = ["order", "amount", "refunded", "state"].map((reason, i) => ({
      ...one,
      orderNumber: `AAR-2026-0009${i}`,
      paymentId: `pay_${i}`,
      reason,
    }));
    const fn = mockApi();
    const base = fn.getMockImplementation()!;
    fn.mockImplementation(async (url: string, init?: RequestInit) =>
      url === "/api/admin/queues/mismatches"
        ? json(200, { rows, truncated: false })
        : base(url, init),
    );
    await mount();
    const text = section("mismatches").textContent;
    for (const words of [
      "Paid against another order",
      "Different amount",
      "Partly refunded",
      "Second payment on this order",
    ])
      expect(text).toContain(words);
  });

  it("offers No refund needed to an admin only", async () => {
    mockApi();
    await mount(OPERATIONS);
    expect(
      within(rowOf("mismatches", 9)).getByRole("button", { name: "I refunded it in Razorpay" }),
    ).toBeEnabled();
    expect(screen.queryByRole("button", { name: "No refund needed" })).not.toBeInTheDocument();
  });

  it("offers Retry refund only for a block that may clear, and Mark refunded for the others", async () => {
    mockApi();
    await mount();
    const rejected = rowOf("refundsBlocked", 2);
    expect(within(rejected).getByRole("button", { name: "Retry refund" })).toBeInTheDocument();
    expect(within(rejected).queryByRole("button", { name: "Mark refunded" })).toBeNull();
    const already = rowOf("refundsBlocked", 3);
    expect(within(already).queryByRole("button", { name: "Retry refund" })).toBeNull();
    expect(within(already).getByLabelText("Razorpay refund id")).toBeInTheDocument();
    expect(within(already).getByRole("button", { name: "Mark refunded" })).toBeInTheDocument();
  });

  it("states the runbook rules before Cancel unpaid and Retry refund", async () => {
    mockApi();
    await mount();
    expect(section("checkBlocked")).toHaveTextContent(
      /different amount, or partly refunded, must first be refunded in full in the Razorpay dashboard/,
    );
    expect(section("refundsBlocked")).toHaveTextContent(
      /partly refunded by hand, refund the rest by hand, so it is refunded in full, before you retry/,
    );
  });
});

describe("acting in a section", () => {
  it("Cancel unpaid asks first, sends once with the row's rev, then reloads the section", async () => {
    const fn = mockApi(() => ({ status: 200, body: { outcome: "cancelled", order: {} } }));
    await mount();
    const before = gets(fn, "queue=check_blocked");
    const r = rowOf("checkBlocked", 1);
    await click(within(r).getByRole("button", { name: "Cancel unpaid" }));
    expect(posts(fn)).toEqual([]);
    const yes = within(r).getByRole("button", { name: "Confirm" });
    fireEvent.click(yes);
    fireEvent.click(yes); // a double click sends once
    await flush();
    expect(posts(fn)).toEqual([
      {
        url: "/api/admin/orders/AAR-2026-00001/payment-check",
        body: { action: "cancel_unpaid", expectedRev: 11 },
      },
    ]);
    expect(gets(fn, "queue=check_blocked")).toBe(before + 1);
    expect(within(section("checkBlocked")).getByRole("status")).toHaveTextContent(
      "Order cancelled as unpaid.",
    );
  });

  it("after any action every section and the counts are read again", async () => {
    const fn = mockApi(() => ({ status: 200, body: { order: {}, refund: null } }));
    await mount();
    const before = {
      cash: gets(fn, "queue=returns_cash_due"),
      mismatches: gets(fn, "/api/admin/queues/mismatches"),
      counts: gets(fn, "/api/admin/dashboard"),
    };
    const cod = rowOf("returnsOpen", 6);
    await click(within(cod).getByRole("button", { name: "Approve (COD, refund outside the app)" }));
    await click(within(cod).getByRole("button", { name: "Confirm" }));
    // The approved COD return moves to "COD return cash to hand back": that list is read again.
    expect(gets(fn, "queue=returns_cash_due")).toBe(before.cash + 1);
    expect(gets(fn, "/api/admin/queues/mismatches")).toBe(before.mismatches + 1);
    expect(gets(fn, "/api/admin/dashboard")).toBe(before.counts + 1);
    // The answer stays in the section that acted.
    expect(within(section("returnsOpen")).getByRole("status")).toHaveTextContent(
      "Hand the cash back",
    );
  });

  it("a section that fails to load says so and keeps the others", async () => {
    const fn = mockApi();
    fn.mockImplementation(async (url: string) =>
      url.includes("queue=refund_blocked")
        ? json(500, { error: "server" })
        : url.includes("queue=")
          ? json(200, { rows: [], next: null })
          : json(200, { rows: [], truncated: false, next: null }),
    );
    await mount();
    expect(within(section("refundsBlocked")).getByRole("alert")).toHaveTextContent(
      "This queue could not be loaded: something went wrong on our side. Try again in a moment.",
    );
    expect(within(section("checkBlocked")).getByText("Nothing waiting.")).toBeInTheDocument();
  });
});

describe("landing and counts", () => {
  it("scrolls to and focuses the hash's section once every list has loaded", async () => {
    const scrolled: string[] = [];
    const spy = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (
      this: HTMLElement,
    ) {
      scrolled.push(this.id);
    });
    window.history.replaceState(null, "", "#refundsBlocked");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fn = mockApi();
    const base = fn.getMockImplementation()!;
    fn.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes("queue=check_blocked")) await gate; // a list above the target is slow
      return base(url, init);
    });
    await mount();
    expect(scrolled).toEqual([]);
    release();
    await flush();
    expect(scrolled).toEqual(["refundsBlocked"]);
    expect(document.activeElement).toBe(section("refundsBlocked"));
    window.history.replaceState(null, "", "#");
    spy.mockRestore();
  });

  it("still lands on the hash's section when a list above it fails to load", async () => {
    const scrolled: string[] = [];
    const spy = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (
      this: HTMLElement,
    ) {
      scrolled.push(this.id);
    });
    window.history.replaceState(null, "", "#refundsBlocked");
    const fn = mockApi();
    const base = fn.getMockImplementation()!;
    fn.mockImplementation(async (url: string, init?: RequestInit) =>
      url.includes("queue=check_blocked") ? json(500, { error: "server" }) : base(url, init),
    );
    await mount();
    await flush();
    expect(within(section("checkBlocked")).getByRole("alert")).toBeInTheDocument();
    expect(scrolled).toEqual(["refundsBlocked"]);
    expect(document.activeElement).toBe(section("refundsBlocked"));
    window.history.replaceState(null, "", "#");
    spy.mockRestore();
  });

  it("does not move the page if the user scrolled or typed before the lists finished", async () => {
    const spy = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
    window.history.replaceState(null, "", "#refundsBlocked");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fn = mockApi();
    const base = fn.getMockImplementation()!;
    fn.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes("queue=check_blocked")) await gate;
      return base(url, init);
    });
    await mount();
    fireEvent.wheel(window);
    release();
    await flush();
    expect(spy).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(section("refundsBlocked"));
    window.history.replaceState(null, "", "#");
    spy.mockRestore();
  });

  it("on a phone, a section's rows are no extra tab stop (nothing scrolls there)", async () => {
    const mq = vi.fn((query: string) => ({
      matches: query.includes("max-width: 560px"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    vi.stubGlobal("matchMedia", mq);
    mockApi();
    await mount();
    const wrap = section("checkBlocked").querySelector(".tbl-wrap")!;
    expect(wrap).not.toHaveAttribute("tabindex");
    expect(wrap).not.toHaveAttribute("role");
  });

  it("shows each section's exact count from the dashboard, not the rows one page holds", async () => {
    mockApi();
    await mount();
    expect(
      within(section("refundsBlocked")).getByRole("heading", { level: 2 }).parentElement,
    ).toHaveTextContent("57");
  });

  it("labels each cell for the phone layout", async () => {
    mockApi();
    await mount();
    const cells = rowOf("checkBlocked", 1).querySelectorAll("td");
    expect([...cells].map((c) => c.dataset.label)).toEqual([
      "Order",
      "Customer",
      "Payment",
      "Status",
      "Waiting",
      "Action",
    ]);
  });
});

describe("roles", () => {
  it("a pharmacist sees the order queues but no mismatches and no actions", async () => {
    const fn = mockApi();
    await mount(PHARMACIST);
    expect(document.getElementById("mismatches")).toBeNull();
    expect(gets(fn, "/api/admin/queues/mismatches")).toBe(0);
    expect(rowOf("checkBlocked", 1)).toBeInTheDocument();
    const main = screen.getByRole("main");
    expect(
      within(main)
        .queryAllByRole("button")
        .filter((b) => b.closest("table")),
    ).toEqual([]);
    expect(main).toHaveTextContent("Your role can see these queues but not act on them.");
  });

  it("says nothing it may not claim", async () => {
    mockApi();
    await mount(ADMIN);
    expect(findClaims(document.body.textContent ?? "")).toEqual([]);
  });
});
