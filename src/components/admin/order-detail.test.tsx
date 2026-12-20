import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findClaims } from "../../../tests/helpers/claims";
import { mockPathname } from "../../../tests/helpers/navigation-mocks";
import type { StaffOrderReturn, StaffOrderView } from "@/server/admin/orders";
import type { StaffCap } from "@/server/admin/permissions";
import { ADMIN_LIVE_PAGES, AdminShell, type StaffMe } from "./admin-shell";
import { OrderDetail } from "./order-detail";

const NUMBER = "AAR-2026-00061";
const OPERATIONS: StaffMe = {
  id: "u2",
  displayName: "Ravi Nair",
  role: "operations",
  caps: ["dashboard.read", "orders.read", "orders.act", "queues.act"] satisfies StaffCap[],
  idleMs: 1_800_000,
};
const PHARMACIST: StaffMe = {
  ...OPERATIONS,
  displayName: "Dr Meera Rao",
  role: "pharmacist",
  caps: ["dashboard.read", "rx.read", "orders.read"] satisfies StaffCap[],
};

const RETURN: StaffOrderReturn = {
  status: "approved",
  reason: "damaged",
  settlement: "gateway",
  settled: false,
};

const at = (h: number) => `2026-12-12T0${h}:00:00.000Z`;
function view(over: Partial<StaffOrderView> = {}): StaffOrderView {
  return {
    number: NUMBER,
    status: "packed",
    placedAt: at(1),
    customerName: "Karan Shah",
    itemsLabel: "Minoxidil 5% ×2",
    packs: 2,
    payablePaise: 129900,
    method: "prepaid",
    paymentStatus: "paid",
    rxStatus: "approved",
    flags: {
      checkBlocked: false,
      refundBlocked: null,
      codToCollect: false,
      codCollected: false,
      returnOpen: false,
    },
    updatedAt: at(4),
    rev: 4,
    lines: [
      {
        slug: "minoxidil-5",
        name: "Minoxidil 5%",
        packLabel: "60 ml",
        rxRequired: true,
        mrpPaise: 70000,
        unitPaise: 64950,
        qty: 2,
        image: {} as never,
      },
    ],
    totals: {
      packs: 2,
      mrpPaise: 140000,
      discountPaise: 10100,
      discountPerPackPaise: 2000,
      deliveryPaise: 0,
      payablePaise: 129900,
    },
    address: {
      name: "Karan Shah",
      mobile: "+919876543210",
      line1: "12 Park Road",
      line2: "Indiranagar",
      pincode: "560038",
      city: "Bengaluru",
      state: "Karnataka",
    },
    payment: {
      method: "prepaid",
      status: "paid",
      paidAt: at(1),
      codCollectedAt: null,
      refund: null,
      checkBlocked: false,
    },
    shipment: null,
    cancel: null,
    return: null,
    history: [
      { from: "pending_payment", to: "placed", at: at(1), by: "system" },
      { from: "placed", to: "confirmed", at: at(2), by: "staff" },
      { from: "confirmed", to: "packed", at: at(3), by: "staff" },
    ],
    rx: { id: "a".repeat(24), status: "approved" },
    actions: ["ship", "hold"],
    holdAutoCancelAt: null,
    otherOrders: [],
    ...over,
  };
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
const brief = (v: StaffOrderView, over: object = {}) => ({
  number: v.number,
  status: v.status,
  rev: v.rev,
  actions: v.actions,
  ...over,
});

/** GET answers `views` in turn (the last repeats); a POST answers `post(body)`. */
/** Answers the Messages panel's own read (D21: an empty list) and leaves every other call to \`handler\`. */
function withMessages<T extends (url: string, init?: RequestInit) => Promise<Response>>(
  handler: T,
) {
  return (url: string, init?: RequestInit) =>
    String(url).endsWith("/notifications")
      ? Promise.resolve(json(200, { rows: [] }))
      : handler(url, init);
}

function mockApi(views: StaffOrderView[], post?: (body: Record<string, unknown>) => Response) {
  let gets = 0;
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      return post ? post(JSON.parse(init.body as string)) : json(200, { order: {}, refund: null });
    }
    // The Messages panel's own read (D21) is not a detail read.
    if (String(url).endsWith("/notifications")) return json(200, { rows: [] });
    const v = views[Math.min(gets++, views.length - 1)]!;
    return json(200, { order: v });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
const posts = (fn: ReturnType<typeof mockApi>) =>
  fn.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === "POST");
const sent = (fn: ReturnType<typeof mockApi>, i = 0) =>
  JSON.parse((posts(fn)[i]![1] as RequestInit).body as string) as Record<string, unknown>;

async function mount(me: StaffMe = OPERATIONS, smsOffered?: boolean) {
  render(
    <AdminShell
      me={me}
      warning={null}
      onSignOut={() => {}}
      onStay={() => {}}
      livePages={ADMIN_LIVE_PAGES}
    >
      <OrderDetail number={NUMBER} smsOffered={smsOffered} />
    </AdminShell>,
  );
  // The loading placeholder also has the number as its h1: wait for the loaded order itself.
  await screen.findByRole("list", { name: "Order history" });
}
const actionsPanel = () => screen.getByRole("region", { name: "Next steps" });
const buttonNames = (el: HTMLElement) =>
  within(el)
    .getAllByRole("button")
    .map((b) => b.textContent);
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } });

beforeEach(() => {
  mockPathname.value = `/admin/orders/${NUMBER}`;
});
afterEach(() => vi.unstubAllGlobals());

describe("the order detail", () => {
  it("has a Messages panel that reads this order's messages", async () => {
    const fn = mockApi([view()]);
    await mount();
    expect(await screen.findByRole("heading", { level: 2, name: "Messages" })).toBeInTheDocument();
    expect(fn.mock.calls.map((c) => String(c[0]))).toContain(
      `/api/admin/orders/${NUMBER}/notifications`,
    );
    expect(await screen.findByText("No messages were sent for this order.")).toBeInTheDocument();
  });

  it("shows the online discount as its own line, so the figures add up to what was charged", async () => {
    const totals = {
      ...view().totals,
      discountPaise: 10_100,
      prepaidDiscountPaise: 13_000,
      payablePaise: 116_900,
    };
    mockApi([view({ totals, payablePaise: totals.payablePaise })]);
    await mount();
    const row = (await screen.findByText("Online payment discount")).closest("tr");
    expect(row).toHaveTextContent("−₹130");
    expect(screen.getByRole("row", { name: /^Total/ })).toHaveTextContent("₹1,169");
    cleanup();
    mockApi([view()]);
    await mount();
    await screen.findByText("MRP total");
    expect(screen.queryByText("Online payment discount")).toBeNull();
  });

  it("reads the messages again once an action has moved the order (D24 Minor 3)", async () => {
    const held = view({ status: "on_hold", actions: ["confirm", "cancel"], rev: 5 });
    const fn = mockApi([view(), held], () => json(200, { order: brief(held), refund: null }));
    await mount();
    const reads = () => fn.mock.calls.filter((c) => String(c[0]).endsWith("/notifications")).length;
    await waitFor(() => expect(reads()).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: "Put on hold" }));
    await waitFor(() => expect(screen.getAllByText("On hold").length).toBeGreaterThan(0));
    await waitFor(() => expect(reads()).toBe(2));
  });

  it("shows the timeline in words, the items, the totals, the address and the payment", async () => {
    mockApi([view()]);
    await mount();
    const tl = screen.getByRole("list", { name: "Order history" });
    const steps = within(tl)
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    expect(steps[0]).toContain("Order placed");
    expect(steps[1]).toContain("Payment received");
    expect(steps[1]).toContain("System");
    expect(steps[2]).toContain("Confirmed");
    expect(steps[2]).toContain("Staff");
    expect(steps.at(-1)).toContain("Packed");
    expect(screen.getByText("Minoxidil 5%")).toBeInTheDocument();
    // One cell for both counts: side by side, "2" and "2 strips" read as "22 strips".
    expect(screen.getByText("2 × 60 ml").closest("td")).toHaveTextContent(/^2 × 60 ml2 packs$/);
    expect(screen.queryByRole("cell", { name: "2" })).toBeNull();
    expect(screen.getAllByText((_, el) => el?.textContent === "₹1,299").length).toBeGreaterThan(0);
    expect(screen.getByText(/12 Park Road/)).toBeInTheDocument();
    expect(screen.getByText(/Karnataka/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /All orders/ })).toHaveAttribute(
      "href",
      "/admin/orders",
    );
  });

  it("renders the history without a React key warning (the first step and a placed entry)", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockApi([view()]);
    await mount();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("offers only the actions the order lists: a packed order has Ship and Hold", async () => {
    mockApi([view()]);
    await mount();
    expect(buttonNames(actionsPanel())).toEqual(["Ship order", "Put on hold"]);
  });

  it("gives a pharmacist the detail with no action buttons", async () => {
    mockApi([view()]);
    await mount(PHARMACIST);
    expect(screen.queryByRole("region", { name: "Next steps" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /ship|hold|cancel|confirm|pack|deliver/i }),
    ).toBeNull();
    expect(
      screen.getByText("Operations or Admin role needed to change orders."),
    ).toBeInTheDocument();
  });

  it("shows the Rx status for operations without a link they cannot use", async () => {
    mockApi([view()]);
    await mount();
    expect(screen.getByText("Approved")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /prescriptions/i })).toBeNull();
  });

  it("links the prescription's own review page, not the list, for a role that may read it", async () => {
    const v = view();
    mockApi([v]);
    await mount(PHARMACIST);
    expect(screen.getByRole("link", { name: v.rx!.id.slice(-6) })).toHaveAttribute(
      "href",
      `/admin/prescriptions/${v.rx!.id}`,
    );
  });

  it("explains a blocked refund, points to the queues and offers only Mark refunded for amount_mismatch", async () => {
    const v = view({
      status: "cancelled",
      actions: [],
      paymentStatus: "refund_pending",
      flags: { ...view().flags, refundBlocked: "amount_mismatch" },
      payment: {
        ...view().payment,
        status: "refund_pending",
        refund: {
          id: null,
          claimUntil: null,
          requestedAt: null,
          processedAt: null,
          blocked: "amount_mismatch",
        },
      },
    });
    mockApi([v]);
    await mount();
    expect(screen.getByText(/Refund blocked: needs staff/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the queues" })).toHaveAttribute(
      "href",
      "/admin/queues",
    );
    expect(screen.queryByRole("button", { name: "Retry refund" })).toBeNull();
    expect(screen.getByLabelText("Razorpay refund id")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Mark refunded" })).toBeInTheDocument();
  });

  it("acts on a blocked payment check from the detail, then reads the order again", async () => {
    const blocked = view({
      status: "pending_payment",
      actions: [],
      paymentStatus: "pending",
      flags: { ...view().flags, checkBlocked: true },
      payment: { ...view().payment, status: "pending", paidAt: null, checkBlocked: true },
    });
    const fn = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? json(200, { outcome: "released", order: {} })
        : json(200, { order: blocked }),
    );
    vi.stubGlobal("fetch", withMessages(fn));
    await mount();
    expect(screen.getByRole("button", { name: "Cancel unpaid" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText(/No payment found/)).toBeInTheDocument();
    const calls = fn.mock.calls.map((c) => [c[0], c[1]?.method ?? "GET"]);
    expect(calls).toEqual([
      [`/api/admin/orders/${NUMBER}`, "GET"],
      [`/api/admin/orders/${NUMBER}/payment-check`, "POST"],
      [`/api/admin/orders/${NUMBER}`, "GET"],
    ]);
  });

  it("never offers the plain Cancel on an order whose payment checks are blocked: only Cancel unpaid", async () => {
    mockApi([
      view({
        status: "pending_payment",
        actions: ["cancel"],
        paymentStatus: "pending",
        flags: { ...view().flags, checkBlocked: true },
        payment: { ...view().payment, status: "pending", paidAt: null, checkBlocked: true },
      }),
    ]);
    await mount();
    expect(screen.getByRole("button", { name: "Cancel unpaid" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel order" })).toBeNull();
  });

  it("holds the blocked-payment buttons while the order is read again", async () => {
    const blocked = view({
      status: "pending_payment",
      actions: [],
      paymentStatus: "pending",
      flags: { ...view().flags, checkBlocked: true },
      payment: { ...view().payment, status: "pending", paidAt: null, checkBlocked: true },
    });
    let gets = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fn = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return json(409, { error: "stale" });
      if (gets++ > 0) await gate;
      return json(200, { order: blocked });
    });
    vi.stubGlobal("fetch", withMessages(fn));
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(3));
    expect(screen.getByRole("button", { name: "Check again" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel unpaid" })).toBeDisabled();
    release();
    await waitFor(() => expect(screen.getByRole("button", { name: "Check again" })).toBeEnabled());
  });

  it("a refusal that did not reload is not shown later over a successful return", async () => {
    const history = [
      ...view().history,
      {
        from: "shipped" as const,
        to: "delivered" as const,
        at: new Date(Date.now() - 3_600_000).toISOString(),
        by: "staff" as const,
      },
    ];
    const noReturn = view({ status: "delivered", actions: [], rev: 4, history });
    const opened = view({
      status: "delivered",
      actions: [],
      rev: 5,
      history,
      return: { status: "open", reason: "damaged", settlement: null, settled: false },
    });
    let postsSent = 0;
    const fn = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return postsSent++ === 0
          ? json(429, { error: "rate_limited" })
          : json(200, { order: {}, refund: null });
      }
      return json(200, { order: postsSent > 1 ? opened : noReturn });
    });
    vi.stubGlobal("fetch", withMessages(fn));
    await mount({ ...OPERATIONS, caps: [...OPERATIONS.caps, "returns.act"] });
    const panel = screen.getByRole("region", { name: "Open a return" });
    fireEvent.change(within(panel).getByLabelText("Reason"), { target: { value: "damaged" } });
    fireEvent.change(within(panel).getByLabelText("When did the customer report it?"), {
      target: { value: new Date(Date.now() - 60_000 + 330 * 60_000).toISOString().slice(0, 16) },
    });
    fireEvent.click(within(panel).getByRole("button", { name: "Open return" }));
    expect(await within(panel).findByRole("alert")).toHaveTextContent("Too many changes");
    fireEvent.click(within(panel).getByRole("button", { name: "Open return" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Open a return" })).toBeNull());
    await waitFor(() => expect(screen.getByText("Return opened.")).toBeInTheDocument());
    expect(screen.queryByText(/Too many changes/)).toBeNull();
  });

  it("says a stale return's refusal once while the form stays", async () => {
    const history = [
      ...view().history,
      {
        from: "shipped" as const,
        to: "delivered" as const,
        at: new Date(Date.now() - 3_600_000).toISOString(),
        by: "staff" as const,
      },
    ];
    const fn = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? json(409, { error: "stale" })
        : json(200, { order: view({ status: "delivered", actions: [], history }) }),
    );
    vi.stubGlobal("fetch", withMessages(fn));
    await mount({ ...OPERATIONS, caps: [...OPERATIONS.caps, "returns.act"] });
    const panel = screen.getByRole("region", { name: "Open a return" });
    fireEvent.change(within(panel).getByLabelText("Reason"), { target: { value: "damaged" } });
    fireEvent.change(within(panel).getByLabelText("When did the customer report it?"), {
      target: { value: new Date(Date.now() - 60_000 + 330 * 60_000).toISOString().slice(0, 16) },
    });
    fireEvent.click(within(panel).getByRole("button", { name: "Open return" }));
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(within(panel).getByRole("alert")).toBeInTheDocument());
    expect(screen.getAllByText(/This order changed while you were looking at it/)).toHaveLength(1);
  });

  it("keeps the answer of a payment action on screen after the reload unblocks the order", async () => {
    const blocked = view({
      status: "pending_payment",
      actions: [],
      paymentStatus: "pending",
      flags: { ...view().flags, checkBlocked: true },
      payment: { ...view().payment, status: "pending", paidAt: null, checkBlocked: true },
    });
    const placed = view({ status: "placed", actions: [], rev: 6 });
    let gets = 0;
    const fn = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? json(200, { outcome: "placed", order: {} })
        : json(200, { order: gets++ === 0 ? blocked : placed }),
    );
    vi.stubGlobal("fetch", withMessages(fn));
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Check again" })).toBeNull());
    expect(screen.getByText("Payment found: the order is placed.")).toBeInTheDocument();
  });

  it("says so when the reload after a payment action fails, and keeps the answer", async () => {
    const blocked = view({
      status: "pending_payment",
      actions: [],
      paymentStatus: "pending",
      flags: { ...view().flags, checkBlocked: true },
      payment: { ...view().payment, status: "pending", paidAt: null, checkBlocked: true },
    });
    let gets = 0;
    const fn = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? json(200, { outcome: "released", order: {} })
        : gets++ === 0
          ? json(200, { order: blocked })
          : json(500, { error: "server" }),
    );
    vi.stubGlobal("fetch", withMessages(fn));
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(3));
    await waitFor(() =>
      expect(screen.getByText(/could not be read again/)).toHaveTextContent(
        "The order could not be read again: something went wrong on our side. Try again in a moment. The change above was saved.",
      ),
    );
    expect(screen.getByText(/No payment found/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(NUMBER);
  });

  it.each([
    [{ settlement: "offline", settled: false }, /The cash is not recorded as handed back yet/],
    [{ settlement: "offline", settled: true }, /The cash has been handed back to the customer/],
    [{ settlement: "gateway", settled: false }, null],
  ] as const)("an approved return says where COD cash stands (%j)", async (over, words) => {
    mockApi([view({ status: "delivered", actions: [], return: { ...RETURN, ...over } })]);
    await mount();
    const panel = screen.getByRole("region", { name: "Return" });
    expect(panel).toHaveTextContent("Return approved");
    // Its cash was never recorded as collected, so nothing may assume the customer paid.
    if (over.settlement === "offline" && !over.settled)
      expect(panel).toHaveTextContent("This order’s cash is not recorded as collected.");
    else if (words) expect(panel).toHaveTextContent(words);
    else expect(panel).not.toHaveTextContent(/cash/i);
  });

  it("a collected COD order's return says its cash is still to hand back", async () => {
    const v = view({
      status: "delivered",
      actions: [],
      return: { ...RETURN, settlement: "offline" },
    });
    mockApi([{ ...v, payment: { ...v.payment, method: "cod", codCollectedAt: at(5) } }]);
    await mount();
    expect(screen.getByRole("region", { name: "Return" })).toHaveTextContent(
      /The cash is not recorded as handed back yet/,
    );
  });

  it("offers the return form on a delivered order with no return, to roles that act on returns", async () => {
    const delivered = view({
      status: "delivered",
      actions: [],
      history: [
        ...view().history,
        { from: "shipped", to: "delivered", at: "2026-12-13T04:30:00.000Z", by: "staff" },
      ],
    });
    mockApi([delivered]);
    await mount({ ...OPERATIONS, caps: [...OPERATIONS.caps, "returns.act"] });
    const panel = screen.getByRole("region", { name: "Open a return" });
    expect(panel).toHaveTextContent("15 Dec 2026, 10:00 am IST");
    expect(within(panel).getByLabelText("When did the customer report it?")).toBeInTheDocument();
  });

  it("a stale return keeps what was typed, says so at the form and reads the order again quietly", async () => {
    const delivered = (rev: number) =>
      view({
        status: "delivered",
        actions: [],
        rev,
        history: [
          ...view().history,
          {
            from: "shipped",
            to: "delivered",
            at: new Date(Date.now() - 3_600_000).toISOString(),
            by: "staff",
          },
        ],
      });
    let gets = 0;
    const fn = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? json(409, { error: "stale" })
        : json(200, { order: delivered(gets++ === 0 ? 4 : 5) }),
    );
    vi.stubGlobal("fetch", withMessages(fn));
    await mount({ ...OPERATIONS, caps: [...OPERATIONS.caps, "returns.act"] });
    const panel = screen.getByRole("region", { name: "Open a return" });
    fireEvent.change(within(panel).getByLabelText("Reason"), { target: { value: "damaged" } });
    const when = new Date(Date.now() - 60_000 + 330 * 60_000).toISOString().slice(0, 16);
    fireEvent.change(within(panel).getByLabelText("When did the customer report it?"), {
      target: { value: when },
    });
    fireEvent.change(within(panel).getByLabelText("Note (optional)"), {
      target: { value: "Torn box" },
    });
    fireEvent.click(within(panel).getByRole("button", { name: "Open return" }));
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(3)); // GET, POST, quiet GET
    const after = screen.getByRole("region", { name: "Open a return" });
    expect(within(after).getByRole("alert")).toHaveTextContent(
      "This order changed while you were looking at it.",
    );
    expect(after).not.toHaveTextContent(/queue/i);
    expect(within(after).getByLabelText("Reason")).toHaveValue("damaged");
    expect(within(after).getByLabelText("When did the customer report it?")).toHaveValue(when);
    expect(within(after).getByLabelText("Note (optional)")).toHaveValue("Torn box");
    expect(screen.queryByText(/could not be loaded/)).toBeNull();
    // The next send carries the order as it now is.
    fireEvent.click(within(after).getByRole("button", { name: "Open return" }));
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(4));
    const body = JSON.parse(String(fn.mock.calls[3]![1]!.body)) as { expectedRev: number };
    expect(body.expectedRev).toBe(5);
  });

  it("keeps a stale return's answer at the top when a colleague opened the return first", async () => {
    const history = [
      ...view().history,
      {
        from: "shipped" as const,
        to: "delivered" as const,
        at: new Date(Date.now() - 3_600_000).toISOString(),
        by: "staff" as const,
      },
    ];
    const noReturn = view({ status: "delivered", actions: [], rev: 4, history });
    const opened = view({
      status: "delivered",
      actions: [],
      rev: 5,
      history,
      return: { status: "open", reason: "damaged", settlement: null, settled: false },
    });
    let gets = 0;
    const fn = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? json(409, { error: "stale" })
        : json(200, { order: gets++ === 0 ? noReturn : opened }),
    );
    vi.stubGlobal("fetch", withMessages(fn));
    await mount({ ...OPERATIONS, caps: [...OPERATIONS.caps, "returns.act"] });
    const panel = screen.getByRole("region", { name: "Open a return" });
    fireEvent.change(within(panel).getByLabelText("Reason"), { target: { value: "damaged" } });
    fireEvent.change(within(panel).getByLabelText("When did the customer report it?"), {
      target: { value: new Date(Date.now() - 60_000 + 330 * 60_000).toISOString().slice(0, 16) },
    });
    fireEvent.click(within(panel).getByRole("button", { name: "Open return" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Open a return" })).toBeNull());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This order changed while you were looking at it.",
    );
    expect(screen.getByText("Return open")).toBeInTheDocument();
  });

  it("shows no return form without returns.act, or once the order has a return", async () => {
    const delivered = view({
      status: "delivered",
      actions: [],
      history: [...view().history, { from: "shipped", to: "delivered", at: at(5), by: "staff" }],
    });
    mockApi([delivered]);
    await mount();
    expect(screen.queryByRole("region", { name: "Open a return" })).toBeNull();
  });

  it("shows the status of a return, typed, with no raw code", async () => {
    mockApi([view({ status: "delivered", actions: [], return: RETURN })]);
    await mount();
    expect(screen.getByText("Return approved")).toBeInTheDocument();
  });

  it("shows when an order on hold is cancelled for good", async () => {
    mockApi([view({ status: "on_hold", actions: ["confirm", "cancel"], holdAutoCancelAt: at(9) })]);
    await mount();
    expect(screen.getByText(/cancelled and refunded on/)).toBeInTheDocument();
  });

  it("words the hold's end by the real state: an unpaid COD order has nothing to refund (V3 m6)", async () => {
    const base = view();
    mockApi([
      view({
        status: "on_hold",
        method: "cod",
        paymentStatus: "pending",
        payment: { ...base.payment, method: "cod", status: "pending", paidAt: null },
        actions: ["confirm", "cancel"],
        holdAutoCancelAt: at(9),
      }),
    ]);
    await mount();
    expect(screen.getByText(/the order is cancelled on/)).toBeInTheDocument();
    expect(screen.getByText(/there is nothing to refund/)).toBeInTheDocument();
    expect(screen.queryByText(/cancelled and refunded/)).toBeNull();
  });

  it("says a prepaid order on hold with its refund pending is cancelled and refunded (V3 m6)", async () => {
    const base = view();
    mockApi([
      view({
        status: "on_hold",
        paymentStatus: "refund_pending",
        payment: { ...base.payment, status: "refund_pending" },
        actions: ["confirm", "cancel"],
        holdAutoCancelAt: at(9),
      }),
    ]);
    await mount();
    expect(screen.getByText(/cancelled and refunded on/)).toBeInTheDocument();
    expect(screen.queryByText(/nothing to refund/)).toBeNull();
  });

  it("names the reason an order is on hold, and only there (V3 m5)", async () => {
    const base = view();
    mockApi([
      view({
        status: "on_hold",
        actions: ["confirm", "cancel"],
        holdAutoCancelAt: at(9),
        history: [
          ...base.history,
          { from: "packed", to: "on_hold", at: at(4), by: "staff", reason: "rx_query" },
        ],
      }),
    ]);
    await mount();
    expect(screen.getByText(/On hold: Prescription query\./)).toBeInTheDocument();
  });

  it("does not print a hold reason under the Next steps buttons of an order that is not on hold (V3 m5)", async () => {
    mockApi([view()]);
    await mount();
    expect(screen.queryByText(/Reason: Prescription query/)).toBeNull();
    // The reason a hold records belongs to the hold button.
    expect(screen.getByRole("button", { name: "Put on hold" })).toHaveAttribute(
      "title",
      "The reason recorded is: Prescription query",
    );
  });

  it("says so when the order does not exist", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json(404, { error: "not_found" })),
    );
    render(
      <AdminShell me={OPERATIONS} warning={null} onSignOut={() => {}} onStay={() => {}}>
        <OrderDetail number={NUMBER} />
      </AdminShell>,
    );
    expect(await screen.findByText("There is no order with this number.")).toBeInTheDocument();
  });

  it("offers Try again when the order cannot be loaded", async () => {
    const fn = vi.fn(async () => json(500, { error: "server_error" }));
    vi.stubGlobal("fetch", withMessages(fn));
    render(
      <AdminShell me={OPERATIONS} warning={null} onSignOut={() => {}} onStay={() => {}}>
        <OrderDetail number={NUMBER} />
      </AdminShell>,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This order could not be loaded: something went wrong on our side. Try again in a moment.",
    );
    fn.mockImplementation(async () => json(200, { order: view() }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("list", { name: "Order history" })).toBeInTheDocument();
  });

  it("uses no medical claims in any copy it shows", async () => {
    mockApi([
      view({ status: "on_hold", actions: ["confirm", "hold", "cancel"], holdAutoCancelAt: at(9) }),
    ]);
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Cancel order" }));
    expect(findClaims(document.body.textContent ?? "")).toEqual([]);
  });
});

describe("shipping", () => {
  async function openShip() {
    const fn = mockApi([view(), view({ status: "shipped", actions: ["deliver"], rev: 5 })], () =>
      json(200, { order: brief(view({ status: "shipped", rev: 5 })), refund: null }),
    );
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Ship order" }));
    return fn;
  }

  it.each([
    [true, "The customer gets the courier and AWB by SMS and email, and this link by email only."],
    [false, "The customer gets the courier, AWB and this link by email."],
  ])("says how the customer hears of it (SMS offered: %s)", async (on, words) => {
    mockApi([view()]);
    await mount(OPERATIONS, on);
    fireEvent.click(screen.getByRole("button", { name: "Ship order" }));
    expect(screen.getByLabelText("Tracking link (https)")).toHaveAccessibleDescription(
      expect.stringContaining(words),
    );
  });

  it("refuses a courier with an apostrophe before anything is sent", async () => {
    const fn = await openShip();
    type("Courier", "O'Neil");
    type("AWB", "D50194227");
    fireEvent.click(screen.getByRole("button", { name: "Mark shipped" }));
    expect(await screen.findByText(/Courier can use letters, numbers/)).toBeInTheDocument();
    expect(posts(fn)).toHaveLength(0);
  });

  it("refuses a tracking link that is not https, and an empty AWB", async () => {
    const fn = await openShip();
    type("Courier", "Delhivery");
    type("Tracking link (https)", "http://track.example/1");
    fireEvent.click(screen.getByRole("button", { name: "Mark shipped" }));
    expect(await screen.findByText(/must start with https/)).toBeInTheDocument();
    expect(screen.getByText(/Enter the AWB/)).toBeInTheDocument();
    expect(posts(fn)).toHaveLength(0);
  });

  it("offers the five couriers and still takes free text", async () => {
    await openShip();
    const options = [...document.querySelectorAll("datalist option")].map((o) =>
      o.getAttribute("value"),
    );
    expect(options).toEqual(["Delhivery", "Blue Dart", "DTDC", "India Post", "Ekart"]);
    expect(field("Courier").getAttribute("list")).toBe(
      document.querySelector("datalist")!.getAttribute("id"),
    );
  });

  it("sends the AWB as typed with expectedRev, then shows the shipped order", async () => {
    const fn = await openShip();
    type("Courier", "Blue Dart");
    type("AWB", "7743 2209 187");
    type("Tracking link (https)", "https://www.bluedart.com/tracking?awb=77432209187");
    fireEvent.click(screen.getByRole("button", { name: "Mark shipped" }));
    await waitFor(() => expect(posts(fn)).toHaveLength(1));
    expect(sent(fn)).toEqual({
      action: "ship",
      courier: "Blue Dart",
      awb: "7743 2209 187",
      trackingUrl: "https://www.bluedart.com/tracking?awb=77432209187",
      expectedRev: 4,
    });
    expect(await screen.findByText("Order marked as shipped.")).toBeInTheDocument();
    expect(buttonNames(actionsPanel())).toEqual(["Mark delivered"]);
  });

  it("does not send twice when the button is pressed twice", async () => {
    const fn = await openShip();
    type("Courier", "DTDC");
    type("AWB", "D50194227");
    const submit = screen.getByRole("button", { name: "Mark shipped" });
    fireEvent.click(submit);
    fireEvent.click(submit);
    await screen.findByText("Order marked as shipped.");
    expect(posts(fn)).toHaveLength(1);
  });
});

describe("a stale order", () => {
  it("reloads the order, says it changed, and shows the new status", async () => {
    const moved = view({ status: "on_hold", actions: ["confirm", "cancel"], rev: 5 });
    const fn = mockApi([view(), moved], () => json(409, { error: "stale", order: brief(moved) }));
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Put on hold" }));
    expect(
      await screen.findByText(
        "This order changed while you were looking at it. Check it and try again.",
      ),
    ).toBeInTheDocument();
    expect(sent(fn)).toEqual({ action: "hold", reason: "rx_query", expectedRev: 4 });
    await waitFor(() =>
      expect(buttonNames(actionsPanel())).toEqual(["Confirm order", "Cancel order"]),
    );
    expect(screen.getAllByText("On hold").length).toBeGreaterThan(0);
  });
});

describe("delivering and collecting cash", () => {
  const cod = (over: Partial<StaffOrderView> = {}) =>
    view({
      status: "shipped",
      method: "cod",
      paymentStatus: "pending",
      payment: { ...view().payment, method: "cod", status: "pending" },
      actions: ["deliver"],
      ...over,
    });

  it("asks 'Cash collected?' on a COD order and sends the answer", async () => {
    const fn = mockApi([cod(), cod({ status: "delivered", actions: [], rev: 5 })], () =>
      json(200, { order: brief(cod({ status: "delivered", rev: 5 })), refund: null }),
    );
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Mark delivered" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delivery" }));
    expect(await screen.findByText("Say whether the cash was collected.")).toBeInTheDocument();
    expect(posts(fn)).toHaveLength(0);
    fireEvent.click(screen.getByRole("radio", { name: "Yes, cash collected" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delivery" }));
    await waitFor(() => expect(posts(fn)).toHaveLength(1));
    expect(sent(fn)).toEqual({ action: "deliver", cashCollected: true, expectedRev: 4 });
  });

  it("does not ask on a prepaid order", async () => {
    const fn = mockApi([view({ status: "shipped", actions: ["deliver"] })], () =>
      json(200, { order: brief(view()), refund: null }),
    );
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Mark delivered" }));
    expect(screen.queryByText("Cash collected?")).toBeNull();
    await waitFor(() => expect(posts(fn)).toHaveLength(1));
    expect(sent(fn)).toEqual({ action: "deliver", cashCollected: false, expectedRev: 4 });
  });

  it("records cash on a delivered COD order", async () => {
    const delivered = cod({ status: "delivered", actions: ["cod_collected"] });
    const fn = mockApi([delivered], () => json(200, { order: brief(delivered), refund: null }));
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Mark cash collected" }));
    await waitFor(() => expect(posts(fn)).toHaveLength(1));
    expect(sent(fn)).toEqual({ action: "cod_collected", expectedRev: 4 });
  });
});

describe("cancelling", () => {
  const open = view({ status: "confirmed", actions: ["pack", "hold", "cancel"] });

  it("sends the reason and the optional note, then says what happens to the refund", async () => {
    const fn = mockApi([open, view({ status: "cancelled", actions: [], rev: 5 })], () =>
      json(200, {
        order: brief(view({ status: "cancelled", rev: 5, actions: [] })),
        refund: "requested",
      }),
    );
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Cancel order" }));
    const reasons = within(screen.getByLabelText("Reason"))
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(reasons).toContain("Out of stock");
    expect(reasons).toHaveLength(7);
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "out_of_stock" } });
    type("Note (optional)", "Sold out at the warehouse");
    fireEvent.click(screen.getByRole("button", { name: "Cancel this order" }));
    await waitFor(() => expect(posts(fn)).toHaveLength(1));
    expect(sent(fn)).toEqual({
      action: "cancel",
      reason: "out_of_stock",
      note: "Sold out at the warehouse",
      expectedRev: 4,
    });
    expect(await screen.findByText("Order cancelled. Refund requested.")).toBeInTheDocument();
  });

  it.each([
    ["processed", "Refunded"],
    ["failed", "Refund will be retried automatically"],
    ["blocked", "Refund blocked: needs staff"],
  ])("says %s as %s", async (outcome, words) => {
    mockApi([open], () => json(200, { order: brief(open), refund: outcome }));
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Cancel order" }));
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "other" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel this order" }));
    expect(await screen.findByText(new RegExp(`Order cancelled\\. ${words}`))).toBeInTheDocument();
  });

  it.each([
    ["U+2028 line separator", "one\u2028two"],
    ["a soft hyphen", "one\u00adtwo"],
    ["a zero-width joiner", "one\u200dtwo"],
  ])("refuses a note with %s before sending, by the server's own rule", async (_name, note) => {
    const fn = mockApi([open], () => json(200, { order: brief(open), refund: null }));
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Cancel order" }));
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "out_of_stock" } });
    type("Note (optional)", note);
    fireEvent.click(screen.getByRole("button", { name: "Cancel this order" }));
    expect(
      await screen.findByText(
        "The note has invisible or special characters (such as line breaks). Remove them and try again.",
      ),
    ).toBeInTheDocument();
    expect(posts(fn)).toHaveLength(0);
  });

  it("shows a 400 on the note as a field message, not a reload prompt", async () => {
    mockApi([open], () => json(400, { error: "invalid_request" }));
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Cancel order" }));
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "out_of_stock" } });
    type("Note (optional)", "fine looking note");
    fireEvent.click(screen.getByRole("button", { name: "Cancel this order" }));
    expect(
      await screen.findByText(
        "The note was not accepted. Remove any invisible or special characters and try again.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Reload the order/)).toBeNull();
    expect(screen.getByLabelText("Note (optional)")).toHaveAttribute("aria-invalid", "true");
  });

  it("offers Cancel on an order whose only action is cancel (an unpaid order)", async () => {
    mockApi([view({ status: "pending_payment", actions: ["cancel"] })]);
    await mount();
    expect(buttonNames(actionsPanel())).toEqual(["Cancel order"]);
    expect(screen.queryByText("Nothing more to do on this order.")).toBeNull();
  });

  it("blames a 400 on the note only when a note was sent", async () => {
    mockApi([open], () => json(400, { error: "invalid_request" }));
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Cancel order" }));
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "out_of_stock" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel this order" }));
    expect(
      await screen.findByText(
        "The server did not accept this action. Reload the order and try again.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/The note was not accepted/)).toBeNull();
  });

  it("starts with no reason chosen and refuses to cancel until one is", async () => {
    const fn = mockApi([open], () => json(200, { order: brief(open), refund: null }));
    await mount();
    expect(screen.queryByLabelText("Reason")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel order" }));
    expect(screen.getByLabelText("Reason")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Cancel this order" }));
    expect(await screen.findByText("Choose a reason for the cancellation.")).toBeInTheDocument();
    expect(posts(fn)).toHaveLength(0);
  });

  it("takes the note on one line, sends none when empty, and refuses a control character", async () => {
    const fn = mockApi([open], () => json(200, { order: brief(open), refund: null }));
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Cancel order" }));
    expect(field("Note (optional)").tagName).toBe("INPUT");
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "out_of_stock" } });
    type("Note (optional)", "line one\tline two");
    fireEvent.click(screen.getByRole("button", { name: "Cancel this order" }));
    expect(
      await screen.findByText(
        "The note has invisible or special characters (such as line breaks). Remove them and try again.",
      ),
    ).toBeInTheDocument();
    expect(posts(fn)).toHaveLength(0);
    type("Note (optional)", "");
    fireEvent.click(screen.getByRole("button", { name: "Cancel this order" }));
    await waitFor(() => expect(posts(fn)).toHaveLength(1));
    expect(sent(fn)).toEqual({ action: "cancel", reason: "out_of_stock", expectedRev: 4 });
  });
});

describe("cancelling after packing (D24 I2)", () => {
  const cod = { method: "cod" as const, paymentStatus: "pending" as const };
  const codPayment = { ...view().payment, method: "cod" as const, status: "pending" as const };
  const done = view({ status: "cancelled", actions: [], rev: 5 });

  it("cancels a packed order as out of stock only, naming the refund before it is sent", async () => {
    const packed = view({ actions: ["ship", "hold", "cancel"] });
    const fn = mockApi([packed, done], () =>
      json(200, { order: brief(done), refund: "processed" }),
    );
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Cancel order" }));
    expect(
      screen.getByText(
        "A packed order can only be cancelled as out of stock. The customer gets a message.",
      ),
    ).toBeInTheDocument();
    // No other reason is offered on a packed order.
    expect(screen.queryByLabelText("Reason")).toBeNull();
    expect(posts(fn)).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Cancel and refund ₹1,299" }));
    await waitFor(() => expect(posts(fn)).toHaveLength(1));
    expect(sent(fn)).toEqual({ action: "cancel", reason: "out_of_stock", expectedRev: 4 });
    expect(await screen.findByText("Order cancelled. Refunded.")).toBeInTheDocument();
  });

  it("cancels a packed COD order without a refund in the button", async () => {
    const packed = view({ ...cod, payment: codPayment, actions: ["ship", "hold", "cancel"] });
    const fn = mockApi([packed, done], () => json(200, { order: brief(done), refund: null }));
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Cancel order" }));
    expect(screen.queryByRole("button", { name: /refund/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel this order" }));
    await waitFor(() => expect(posts(fn)).toHaveLength(1));
    expect(sent(fn)).toMatchObject({ action: "cancel", reason: "out_of_stock" });
    expect(await screen.findByText("Order cancelled.")).toBeInTheDocument();
  });

  it("asks before marking a shipped prepaid order returned to sender, naming the refund", async () => {
    const shipped = view({ status: "shipped", actions: ["deliver", "return_to_sender"] });
    const fn = mockApi([shipped, done], () =>
      json(200, { order: brief(done), refund: "requested" }),
    );
    await mount();
    expect(buttonNames(actionsPanel())).toEqual(["Mark delivered", "Returned to sender"]);
    fireEvent.click(screen.getByRole("button", { name: "Returned to sender" }));
    expect(
      screen.getByText(
        "The courier brought this order back. Mark it returned to sender? The order is cancelled and the customer gets a message.",
      ),
    ).toBeInTheDocument();
    expect(posts(fn)).toHaveLength(0);
    // "Not yet" closes the question without sending anything.
    fireEvent.click(screen.getByRole("button", { name: "Not yet" }));
    expect(screen.queryByRole("button", { name: /^Mark returned to sender/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Returned to sender" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Mark returned to sender — refunds ₹1,299" }),
    );
    await waitFor(() => expect(posts(fn)).toHaveLength(1));
    expect(sent(fn)).toEqual({ action: "return_to_sender", expectedRev: 4 });
    expect(
      await screen.findByText("Order cancelled as returned to sender. Refund requested."),
    ).toBeInTheDocument();
  });

  it("says a shipped COD order has no cash to collect", async () => {
    const shipped = view({
      ...cod,
      status: "shipped",
      payment: codPayment,
      actions: ["deliver", "return_to_sender"],
    });
    const fn = mockApi([shipped, done], () => json(200, { order: brief(done), refund: null }));
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Returned to sender" }));
    expect(screen.queryByRole("button", { name: /refunds/ })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Mark returned to sender — no cash to collect" }),
    );
    await waitFor(() => expect(posts(fn)).toHaveLength(1));
    expect(await screen.findByText("Order cancelled as returned to sender.")).toBeInTheDocument();
  });

  it("shows a refused second attempt in words and reads the order again", async () => {
    const shipped = view({ status: "shipped", actions: ["deliver", "return_to_sender"] });
    const fn = mockApi([shipped, done], () =>
      json(409, { error: "invalid_transition", order: brief(done) }),
    );
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Returned to sender" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Mark returned to sender — refunds ₹1,299" }),
    );
    expect(
      await screen.findByText("This order cannot take that step now. Check it and try again."),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByText("Nothing more to do on this order.")).toBeVisible(),
    );
    expect(posts(fn)).toHaveLength(1);
  });
});

describe("a failed action", () => {
  async function holdWith(response: Response) {
    const fn = mockApi([view()], () => response);
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Put on hold" }));
    return fn;
  }

  it("keeps the order and shows the server error as a server error, then lets staff try again", async () => {
    const fn = await holdWith(json(500, { error: "server_error" }));
    expect(
      await screen.findByText("Something went wrong on our side. Try again in a moment."),
    ).toBeInTheDocument();
    await act(async () => {});
    expect(screen.getByRole("button", { name: "Put on hold" })).toBeEnabled();
    expect(posts(fn)).toHaveLength(1);
  });

  it("blames the connection only when the request never got an answer", async () => {
    vi.stubGlobal(
      "fetch",
      withMessages(async (_url: string, init?: RequestInit) => {
        if (init?.method === "POST") throw new TypeError("offline");
        return json(200, { order: view() });
      }),
    );
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Put on hold" }));
    expect(
      await screen.findByText("That did not work. Check your connection and try again."),
    ).toBeInTheDocument();
  });

  it.each([
    [
      409,
      "rx_not_valid",
      "The prescription on this order is not valid now. Check it before going on.",
    ],
    [409, "payment_required", "This order is not paid yet."],
    [
      400,
      "invalid_request",
      "The server did not accept this action. Reload the order and try again.",
    ],
    [404, "not_found", "This order no longer exists. Go back to the orders list."],
    [403, "forbidden", "You do not have access to change orders."],
    [429, "rate_limited", "Too many changes in a short time. Wait a minute and try again."],
    [
      409,
      "conflict",
      "Another change to this order was saved at the same moment. Check it and try again.",
    ],
    [418, "teapot", "The server refused this action (teapot). Reload the order and try again."],
    [
      415,
      "Not A Code!",
      "The server refused this action (unknown). Reload the order and try again.",
    ],
  ])("answers %s %s with its own message", async (status, error, text) => {
    await holdWith(json(status, { error, order: brief(view()) }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByText(/Check your connection/)).toBeNull();
  });

  it("keeps the result when the reload after an action fails, adds its own alert, and holds the action forms until the reload works", async () => {
    let gets = 0;
    const fn = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return json(200, { order: brief(view()), refund: null });
      const n = gets++;
      if (n === 0) return json(200, { order: view() });
      return n === 2
        ? json(200, { order: view({ status: "on_hold", actions: ["confirm"], rev: 5 }) })
        : json(500, { error: "server_error" });
    });
    vi.stubGlobal("fetch", withMessages(fn));
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Put on hold" }));
    // The result stays, and the failed reload says so next to it.
    expect(await screen.findByText("Order put on hold.")).toBeInTheDocument();
    expect(
      await screen.findByText(
        "The order could not be read again: something went wrong on our side. Try again in a moment. The change above was saved.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Order put on hold.")).toBeInTheDocument();
    // The order stays on screen, but no action can be sent from a stale rev.
    expect(screen.getByRole("list", { name: "Order history" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Put on hold" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Ship order" })).toBeNull();
    // Try again reloads; the new order's actions return and the result is still there.
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "Confirm order" })).toBeInTheDocument();
    expect(screen.getByText("Order put on hold.")).toBeInTheDocument();
    expect(posts(fn)).toHaveLength(1);
  });

  it("words a failed reload by what happened: a server error is not a lost connection", async () => {
    let gets = 0;
    const respond = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return json(200, { order: brief(view()), refund: null });
      if (gets++ === 0) return json(200, { order: view() });
      throw new TypeError("offline"); // no answer at all
    });
    vi.stubGlobal("fetch", withMessages(respond));
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Put on hold" }));
    expect(
      await screen.findByText(
        "The order could not be read again. Check your connection and try again. The change above was saved.",
      ),
    ).toBeInTheDocument();
    respond.mockImplementation(async () => json(500, { error: "server_error" }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByText(
        "The order could not be read again: something went wrong on our side. Try again in a moment. The change above was saved.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Check your connection/)).toBeNull();
  });

  it("puts focus on the result after the reload, so it is announced and the keyboard is not lost", async () => {
    mockApi([view(), view({ status: "on_hold", actions: ["confirm"], rev: 5 })], () =>
      json(200, { order: brief(view()), refund: null }),
    );
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Put on hold" }));
    const result = await screen.findByText("Order put on hold.");
    await screen.findByRole("button", { name: "Confirm order" });
    expect(document.activeElement).toBe(result.closest("[role=status]"));
  });

  it("words a refused re-read as a read, beside a saved change, and keeps focus on the alert when Try again fails again", async () => {
    let gets = 0;
    const respond = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return json(200, { order: brief(view()), refund: null });
      return gets++ === 0 ? json(200, { order: view() }) : json(403, { error: "forbidden" });
    });
    vi.stubGlobal("fetch", withMessages(respond));
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Put on hold" }));
    const words = "The order could not be read again (forbidden). The change above was saved.";
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(screen.queryByText(/refused this action/)).toBeNull();
    expect(screen.queryByText(/Check your connection/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByText(words).closest("[role=alert]")),
    );
  });

  it("does not say a change was saved when the action itself was refused and the re-read fails", async () => {
    let gets = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === "POST") return json(409, { error: "stale", order: brief(view()) });
        return gets++ === 0 ? json(200, { order: view() }) : json(500, { error: "server_error" });
      }),
    );
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Put on hold" }));
    expect(
      await screen.findByText(
        "The order could not be read again: something went wrong on our side. Try again in a moment.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/change above was saved/)).toBeNull();
  });

  it("words a rate-limited re-read as waiting, and an initial 4xx as a load refusal naming its code", async () => {
    let gets = 0;
    const respond = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return json(200, { order: brief(view()), refund: null });
      return gets++ === 0 ? json(200, { order: view() }) : json(429, { error: "rate_limited" });
    });
    vi.stubGlobal("fetch", withMessages(respond));
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Put on hold" }));
    expect(
      await screen.findByText(
        "Too many requests in a short time. Wait a minute and try again. The change above was saved.",
      ),
    ).toBeInTheDocument();
    cleanup();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json(403, { error: "forbidden" })),
    );
    render(
      <AdminShell me={OPERATIONS} warning={null} onSignOut={() => {}} onStay={() => {}}>
        <OrderDetail number={NUMBER} />
      </AdminShell>,
    );
    expect(
      await screen.findByText("This order could not be loaded (forbidden)."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Check your connection/)).toBeNull();
  });

  it("holds the action forms while the reload after an action is under way", async () => {
    let release: () => void = () => {};
    let gets = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === "POST") return json(200, { order: brief(view()), refund: null });
        if (gets++ === 0) return json(200, { order: view() });
        await new Promise<void>((r) => (release = r));
        return json(200, { order: view({ status: "on_hold", actions: ["confirm"], rev: 5 }) });
      }),
    );
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Put on hold" }));
    expect(await screen.findByText("Order put on hold.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Put on hold" })).toBeNull();
    await act(async () => release());
    expect(await screen.findByRole("button", { name: "Confirm order" })).toBeInTheDocument();
  });
});
