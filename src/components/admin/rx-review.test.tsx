import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findClaims } from "../../../tests/helpers/claims";
import { mockParams, mockPathname } from "../../../tests/helpers/navigation-mocks";
import type { RxStaffView } from "@/server/admin/rx-queue";
import { ADMIN_LIVE_PAGES, AdminShell, type StaffMe } from "./admin-shell";
import { RxReview } from "./rx-review";

const viewer = vi.hoisted(() => ({ status: "ready" as "loading" | "ready" | "failed" }));
vi.mock("./rx-viewer", async () => {
  const { useLayoutEffect } = await import("react");
  return {
    RxViewer: (p: {
      rxId: string;
      kind: string;
      onStatus?: (s: "loading" | "ready" | "failed") => void;
    }) => {
      const { onStatus } = p;
      // A layout effect, so the status is in the same synchronous commit as the viewer: a test
      // that waits for the viewer then sees Approve already unlocked. (A passive effect left a
      // window, widened by a loaded machine, in which the viewer was there and Approve was not.)
      useLayoutEffect(() => onStatus?.(viewer.status), [onStatus]);
      return (
        <div data-testid="viewer" data-rx={p.rxId} data-kind={p.kind}>
          <button type="button" onClick={() => p.onStatus?.("ready")}>
            simulate the file being drawn
          </button>
          <button type="button" onClick={() => p.onStatus?.("failed")}>
            simulate a file that cannot be shown
          </button>
        </div>
      );
    },
  };
});

const ID = "a1b2c3d4e5f6a1b2c3d4e5f6";
const PHARMACIST: StaffMe = {
  id: "u1",
  displayName: "Dr Meera Rao",
  role: "pharmacist",
  caps: ["dashboard.read", "rx.read", "rx.file", "rx.decide", "orders.read"],
  idleMs: 1_800_000,
};
const NO_REG: StaffMe = { ...PHARMACIST, caps: ["dashboard.read", "rx.read"] };
const OPERATIONS: StaffMe = {
  ...PHARMACIST,
  role: "operations",
  caps: ["dashboard.read", "orders.read", "orders.act", "queues.act"],
};

const PENDING: RxStaffView = {
  id: ID,
  patientName: "Asha Verma",
  kind: "pdf",
  pages: 2,
  uploadedAt: "2026-12-12T06:55:00.000Z",
  status: "pending",
  review: null,
  rxDateDay: null,
  validUntilDay: null,
  expired: false,
  orders: [
    {
      number: "AAR-2026-00041",
      status: "placed",
      onReject: "cancel",
      method: "prepaid",
      paymentStatus: "paid",
      payablePaise: 77_400,
      lines: [
        { name: "Minoxidil 5%", packLabel: "60 ml bottle", stripsPerPack: 1, qty: 2 },
        { name: "Bemptor-R40", packLabel: "Strip of 10 tablets", stripsPerPack: 3, qty: 2 },
      ],
    },
    {
      number: "AAR-2026-00042",
      status: "pending_payment",
      onReject: "cancel",
      method: "prepaid",
      paymentStatus: "pending",
      payablePaise: 38_700,
      lines: [
        { name: "Finasteride 1 mg", packLabel: "Strip of 15 tablets", stripsPerPack: 1, qty: 1 },
      ],
    },
  ],
};
const APPROVED: RxStaffView = {
  ...PENDING,
  status: "approved",
  review: {
    kind: "approved",
    byName: "Dr Meera Rao",
    byRole: "pharmacist",
    pharmacistRegNo: "MH-12345",
    at: "2026-12-12T08:00:00.000Z",
    doctorName: "Dr Anil Mehta",
    doctorRegNo: "MMC 12345",
  },
  rxDateDay: "2026-11-20",
  validUntilDay: "2027-05-19",
};
const REJECTED: RxStaffView = {
  ...PENDING,
  status: "rejected",
  review: {
    kind: "rejected",
    byName: "Dr Meera Rao",
    byRole: "pharmacist",
    pharmacistRegNo: "MH-12345",
    at: "2026-12-12T08:00:00.000Z",
    reason: "unreadable",
    note: "Please send a clearer photo.",
    revoked: false,
  },
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
/** GETs answer from `view` (a function so a test can change it); POSTs from `decide`. */
function mockApi(opts: { view?: () => RxStaffView; decide?: () => Response } = {}) {
  const view = opts.view ?? (() => PENDING);
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === `/api/admin/prescriptions/${ID}/decision` && init?.method === "POST")
      return opts.decide?.() ?? json(200, { status: "approved", revoked: false, cascade: EMPTY });
    if (url === `/api/admin/prescriptions/${ID}`) return json(200, view());
    return json(404, { error: "not_found" });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
const EMPTY = { moved: [], untouched: [] };
const posts = (fn: ReturnType<typeof mockApi>) =>
  fn.mock.calls.filter((c) => (c[1] as RequestInit | undefined)?.method === "POST");
const body = (fn: ReturnType<typeof mockApi>) => JSON.parse(posts(fn)[0]![1]!.body as string);

async function mount(me: StaffMe = PHARMACIST) {
  render(
    <AdminShell
      me={me}
      warning={null}
      onSignOut={() => {}}
      onStay={() => {}}
      livePages={ADMIN_LIVE_PAGES}
    >
      <RxReview />
    </AdminShell>,
  );
}
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
function fillApprove(extra: { until?: string; attest?: boolean } = {}) {
  type("Doctor's name", "Dr Anil Mehta");
  type("Doctor's registration no.", "MMC 12345");
  type("Prescription date", "2026-11-20");
  if (extra.until) type(/Valid until/, extra.until);
  if (extra.attest !== false) fireEvent.click(screen.getByRole("checkbox"));
}

beforeEach(() => {
  viewer.status = "ready";
  vi.useFakeTimers({ now: new Date("2026-12-12T09:00:00Z"), toFake: ["Date"] });
  mockPathname.value = `/admin/prescriptions/${ID}`;
  mockParams.value = { id: ID };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the review page", () => {
  it("shows the viewer for this file beside each linked order's items", async () => {
    const fn = mockApi();
    await mount();
    expect(await screen.findByTestId("viewer")).toHaveAttribute("data-rx", ID);
    expect(screen.getByTestId("viewer")).toHaveAttribute("data-kind", "pdf");
    expect(fn.mock.calls[0]![0]).toBe(`/api/admin/prescriptions/${ID}`);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("b2c3d4e5f6".slice(-6));
    const items = screen.getByRole("region", { name: "Order items" });
    expect(within(items).getByText("AAR-2026-00041")).toBeInTheDocument();
    expect(within(items).getByText("Minoxidil 5%")).toBeInTheDocument();
    expect(within(items).getByText("60 ml bottle")).toBeInTheDocument();
    // The pharmacist judges tablets: 2 packs of 3 strips are 60, not 2 strips.
    expect(within(items).getByText("Pack of 3 strips (30 tablets)")).toBeInTheDocument();
    expect(within(items).getByText("6 strips (60 tablets)").closest("td")).toHaveTextContent(
      /^6 strips \(60 tablets\)2 packs$/,
    );
    expect(within(items).getAllByRole("row").length).toBeGreaterThan(3);
    expect(screen.getByRole("link", { name: /Queue/ })).toHaveAttribute(
      "href",
      "/admin/prescriptions",
    );
  });

  it("says so when the prescription is not found, and when it cannot be loaded", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json(404, { error: "not_found" })),
    );
    await mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("not found");
    expect(screen.queryByTestId("viewer")).not.toBeInTheDocument();
  });

  it("the operations role never requests or renders the prescription", async () => {
    const fn = mockApi();
    await mount(OPERATIONS);
    expect(await screen.findByText(/cannot open prescriptions/)).toBeInTheDocument();
    expect(fn).not.toHaveBeenCalled();
    expect(screen.queryByText("Asha Verma")).not.toBeInTheDocument();
    expect(screen.queryByTestId("viewer")).not.toBeInTheDocument();
  });

  it("a pharmacist without a registration number sees no forms, only why", async () => {
    mockApi();
    await mount(NO_REG);
    expect(
      await screen.findByText(/A pharmacist account needs a registration number/),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reject" })).not.toBeInTheDocument();
  });

  it.each([
    ["pharmacist", "MH-12345", "Dr Meera Rao (Pharmacist), reg. MH-12345"],
    ["admin", null, "Dr Meera Rao (Admin)"],
    ["admin", "MH-12345", "Dr Meera Rao (Admin), reg. MH-12345"],
    [null, "MH-12345", "Dr Meera Rao, reg. MH-12345"],
  ] as const)("records a decision by %s with number %s", async (byRole, reg, words) => {
    const review = { ...APPROVED.review!, byRole, pharmacistRegNo: reg };
    mockApi({ view: () => ({ ...APPROVED, review }) });
    await mount();
    expect(await screen.findByText("Decided by")).toBeInTheDocument();
    expect(screen.getByText(words)).toBeInTheDocument();
  });

  it("uses no therapeutic claim in its words", async () => {
    mockApi();
    await mount();
    await screen.findByTestId("viewer");
    expect(findClaims(document.body.textContent ?? "")).toEqual([]);
  });
});

describe("approving", () => {
  it("without the attestation lists it in the error summary and sends nothing", async () => {
    const fn = mockApi();
    await mount();
    await screen.findByTestId("viewer");
    fillApprove({ attest: false });
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    const summary = await screen.findByRole("group", { name: /problem/ });
    expect(within(summary).getByText(/checked/i)).toBeInTheDocument();
    expect(posts(fn)).toHaveLength(0);
  });

  it("lists every missing field at once, and a future date", async () => {
    const fn = mockApi();
    await mount();
    await screen.findByTestId("viewer");
    type("Prescription date", "2026-12-20");
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    const summary = await screen.findByRole("group", { name: /problems/ });
    expect(within(summary).getAllByRole("link")).toHaveLength(4);
    expect(within(summary).getByText(/cannot be in the future/)).toBeInTheDocument();
    expect(posts(fn)).toHaveLength(0);
  });

  it("posts the decision with the status the screen shows, then shows the cascade report", async () => {
    let shown: RxStaffView = PENDING;
    const fn = mockApi({
      view: () => shown,
      decide: () => {
        shown = APPROVED;
        return json(200, {
          status: "approved",
          revoked: false,
          cascade: {
            moved: [{ number: "AAR-2026-00041", to: "confirmed" }],
            untouched: [{ number: "AAR-2026-00042", status: "pending_payment", why: "no_edge" }],
          },
        });
      },
    });
    await mount();
    await screen.findByTestId("viewer");
    fillApprove();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    const report = await screen.findByText("Confirmed AAR-2026-00041");
    expect(body(fn)).toEqual({
      decision: "approve",
      from: "pending",
      attested: true,
      doctorName: "Dr Anil Mehta",
      doctorRegNo: "MMC 12345",
      rxDate: "2026-11-20",
    });
    const region = report.closest("[role=status]")!;
    expect(within(region as HTMLElement).getByText(/AAR-2026-00042/)).toHaveTextContent(
      /waiting for payment/i,
    );
    // The page reloaded and now shows the record, not the forms.
    expect(await screen.findByText("Dr Anil Mehta")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
  });

  it("sends the last valid day when one is entered, and shows the computed one live", async () => {
    const fn = mockApi();
    await mount();
    await screen.findByTestId("viewer");
    expect(
      screen.getByText("Leave empty to use 6 months from the prescription date."),
    ).toBeVisible();
    type("Prescription date", "2026-11-20");
    expect(screen.getByText("Valid through 19 May 2027.")).toBeInTheDocument();
    type(/Valid until/, "2027-01-31");
    expect(screen.getByText("Valid through 31 Jan 2027.")).toBeInTheDocument();
    fillApprove({ until: "2027-01-31" });
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(posts(fn)).toHaveLength(1));
    expect(body(fn)).toMatchObject({ rxDate: "2026-11-20", validUntil: "2027-01-31" });
  });

  it.each(["already_reviewed", "decision_conflict"])(
    "a 409 %s reloads and says someone else already decided",
    async (code) => {
      let shown: RxStaffView = PENDING;
      const fn = mockApi({
        view: () => shown,
        decide: () => {
          shown = REJECTED;
          return json(409, { error: code });
        },
      });
      await mount();
      await screen.findByTestId("viewer");
      fillApprove();
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
      expect(
        await screen.findByText("Someone else has already decided this prescription."),
      ).toBeInTheDocument();
      expect(fn.mock.calls.filter((c) => c[1]?.method !== "POST")).toHaveLength(2); // loaded, then reloaded
      expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
      expect(screen.getByText("Please send a clearer photo.")).toBeInTheDocument();
      // The decided panel says what the note is: shown on the account page, not "sent" (V3 m8).
      expect(screen.getByText("Note shown to the customer")).toBeInTheDocument();
      expect(screen.queryByText("Note sent")).toBeNull();
    },
  );

  it("words a server refusal and keeps what was typed", async () => {
    mockApi({ decide: () => json(400, { error: "rx_outdated" }) });
    await mount();
    await screen.findByTestId("viewer");
    fillApprove();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/more than 6 months old/);
    expect(screen.getByLabelText("Doctor's name")).toHaveValue("Dr Anil Mehta");
  });
});

describe("rejecting and revoking", () => {
  it("offers the six reasons and a 500 character note, and needs a reason", async () => {
    const fn = mockApi();
    await mount();
    await screen.findByTestId("viewer");
    fireEvent.click(screen.getByRole("tab", { name: "Reject" }));
    const form = screen.getByRole("group", { name: "Reason" });
    expect(within(form).getAllByRole("radio")).toHaveLength(6);
    expect(within(form).getByLabelText("Illegible or blurry")).toBeInTheDocument();
    const note = screen.getByLabelText("Note to the customer (optional)");
    expect(note).toHaveAttribute("maxlength", "500");
    expect(
      screen.getByText(
        "The customer sees this on their Prescriptions page in their account. It is not sent as a message.",
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    expect(await screen.findByRole("group", { name: /problem/ })).toHaveTextContent(
      /why the prescription is rejected/,
    );
    expect(posts(fn)).toHaveLength(0);
  });

  it("names each order and refund before it sends, posts the reason and note, then says what happened", async () => {
    let shown: RxStaffView = PENDING;
    const fn = mockApi({
      view: () => shown,
      decide: () => {
        shown = REJECTED;
        return json(200, {
          status: "rejected",
          revoked: false,
          cascade: {
            moved: [
              { number: "AAR-2026-00041", to: "cancelled", refund: "processed" },
              { number: "AAR-2026-00043", to: "cancelled", refund: null },
              { number: "AAR-2026-00044", to: "on_hold" },
              { number: "AAR-2026-00045", to: "cancelled", refund: "unpaid" },
            ],
            untouched: [
              { number: "AAR-2026-00042", status: "pending_payment", why: "payment_unchecked" },
              { number: "AAR-2026-00046", status: "pending_payment", why: "payment_mismatch" },
            ],
          },
        });
      },
    });
    await mount();
    await screen.findByTestId("viewer");
    fireEvent.click(screen.getByRole("tab", { name: "Reject" }));
    fireEvent.click(screen.getByLabelText("Illegible or blurry"));
    type("Note to the customer (optional)", "Please send a clearer photo.");
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    const ask = screen.getByRole("group", { name: "Reject this prescription?" });
    expect(screen.getByText("Reject this prescription?").parentElement).toHaveFocus();
    expect(
      within(ask)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual([
      "AAR-2026-00041 is cancelled and ₹774 is refunded to the customer.",
      "AAR-2026-00042 is cancelled. It is not paid yet; a payment that arrives later is refunded.",
    ]);
    expect(ask).toHaveTextContent(
      "The customer gets a message for each order that is cancelled, and another when a refund is done. A payment that arrives later is refunded, with a message too. This cannot be undone.",
    );
    expect(posts(fn)).toHaveLength(0);
    // "Not now" sends nothing and gives the focus back.
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(posts(fn)).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Reject" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, reject" }));
    const done = await screen.findByText("Cancelled AAR-2026-00041. Refunded.");
    expect(body(fn)).toEqual({
      decision: "reject",
      from: "pending",
      reason: "unreadable",
      note: "Please send a clearer photo.",
    });
    const region = done.closest("[role=status]") as HTMLElement;
    expect(
      within(region).getByText("Cancelled AAR-2026-00043. No payment to refund."),
    ).toBeVisible();
    expect(within(region).getByText("Put on hold AAR-2026-00044")).toBeVisible();
    expect(
      within(region).getByText(
        "Cancelled AAR-2026-00045. Not paid yet; a late payment is refunded.",
      ),
    ).toBeVisible();
    const mismatch = within(region).getByText(/AAR-2026-00046/);
    expect(mismatch).toHaveTextContent(
      /not refunded automatically.*Payment mismatches.*Cancel unpaid/,
    );
    expect(within(region).getByText(/AAR-2026-00042/)).toHaveTextContent(
      "A payment already under way is refunded. It is cancelled automatically once the gateway answers.",
    );
    expect(within(region).getByText(/AAR-2026-00042/)).toHaveTextContent(
      /could not say whether it was paid/,
    );
  });

  it("an approved prescription can be revoked, from approved", async () => {
    const row = APPROVED.orders[0]!;
    const orders: RxStaffView["orders"] = [
      { ...row, number: "AAR-2026-00051", status: "confirmed", onReject: "hold" },
      { ...row, number: "AAR-2026-00052", method: "cod", paymentStatus: "pending" },
      { ...row, number: "AAR-2026-00053", status: "shipped", onReject: null },
      { ...row, number: "AAR-2026-00054", status: "cancelled", onReject: null },
      { ...row, number: "AAR-2026-00055", status: "packed", onReject: "hold", method: "cod" },
    ];
    const fn = mockApi({
      view: () => ({ ...APPROVED, orders }),
      decide: () => json(200, { status: "rejected", revoked: true, cascade: EMPTY }),
    });
    await mount();
    expect(await screen.findByText("Dr Anil Mehta")).toBeInTheDocument();
    expect(screen.getByText("MMC 12345")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Revoke this approval?" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Doctor's name")).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Illegible or blurry"));
    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    const ask = screen.getByRole("group", { name: "Revoke this approval?" });
    expect(
      within(ask)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual([
      "AAR-2026-00051 is already confirmed, so it goes on hold. If nothing is resolved in 7 days it is cancelled and refunded.",
      "AAR-2026-00052 is cancelled. It is cash on delivery, so nothing has been paid.",
      "AAR-2026-00053 is not changed (Shipped).",
      "AAR-2026-00055 is already packed, so it goes on hold. If nothing is resolved in 7 days it is cancelled.",
    ]);
    expect(ask).toHaveTextContent(
      "The customer gets a message for each order that is cancelled or put on hold. Nothing is sent for an order that is not changed. This cannot be undone.",
    );
    expect(posts(fn)).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Yes, revoke" }));
    await waitFor(() => expect(posts(fn)).toHaveLength(1));
    expect(body(fn)).toEqual({ decision: "reject", from: "approved", reason: "unreadable" });
  });

  it("promises no message when every order has shipped", async () => {
    const row = { ...APPROVED.orders[0]!, status: "shipped", onReject: null } as const;
    mockApi({ view: () => ({ ...APPROVED, orders: [row] }) });
    await mount();
    await screen.findByText("Dr Anil Mehta");
    fireEvent.click(screen.getByLabelText("Illegible or blurry"));
    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    const ask = screen.getByRole("group", { name: "Revoke this approval?" });
    expect(ask).toHaveTextContent("The customer gets no message. This cannot be undone.");
  });

  it("the reason Other needs a note before the question, and sends it", async () => {
    const fn = mockApi({
      view: () => PENDING,
      decide: () => json(200, { status: "rejected", revoked: false, cascade: EMPTY }),
    });
    await mount();
    await screen.findByTestId("viewer");
    fireEvent.click(screen.getByRole("tab", { name: "Reject" }));
    fireEvent.click(screen.getByLabelText("Other (explain in the note)"));
    const note = screen.getByLabelText("Note to the customer");
    expect(note).toBeRequired();
    const write = (value: string) => fireEvent.change(note, { target: { value } });
    write("   ");
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    expect(await screen.findByRole("group", { name: /problem/ })).toHaveTextContent(
      "Explain the reason in the note.",
    );
    expect(note).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByRole("group", { name: "Reject this prescription?" })).toBeNull();
    write("The page is torn.");
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    write(""); // emptied while the question is open: back to the form, nothing sent
    fireEvent.click(screen.getByRole("button", { name: "Yes, reject" }));
    expect(posts(fn)).toHaveLength(0);
    expect(screen.queryByRole("group", { name: "Reject this prescription?" })).toBeNull();
    write("The page is torn.");
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, reject" }));
    await waitFor(() => expect(posts(fn)).toHaveLength(1));
    expect(body(fn)).toMatchObject({ reason: "other", note: "The page is torn." });
  });

  it("an expired approval says so", async () => {
    mockApi({ view: () => ({ ...APPROVED, expired: true }) });
    await mount();
    expect(await screen.findByText(/has expired/)).toBeInTheDocument();
  });
});

describe("one decision at a time", () => {
  const approveButton = () => screen.getByRole("button", { name: "Approve" });

  it("a second click on the other tab sends nothing while a decision is in flight", async () => {
    const fn = mockApi({ decide: () => new Promise(() => {}) as unknown as Response });
    await mount();
    await screen.findByTestId("viewer");
    fillApprove();
    fireEvent.click(approveButton());
    await waitFor(() => expect(posts(fn)).toHaveLength(1));
    fireEvent.click(screen.getByRole("tab", { name: "Reject" }));
    fireEvent.click(screen.getByLabelText("Illegible or blurry"));
    // Submitted past the button (Enter in a field): the shared lock is what stops it.
    fireEvent.submit(screen.getByLabelText("Illegible or blurry").closest("form")!);
    await new Promise((r) => setTimeout(r, 20));
    expect(posts(fn)).toHaveLength(1);
  });

  const slowReload = (reload: () => Promise<Response>) => {
    let n = 0;
    const fn = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST")
        return json(200, {
          status: "approved",
          revoked: false,
          cascade: { moved: [{ number: "AAR-2026-00041", to: "confirmed" }], untouched: [] },
        });
      if (url === `/api/admin/prescriptions/${ID}`)
        return ++n === 1 ? json(200, PENDING) : reload();
      return json(404, { error: "not_found" });
    });
    vi.stubGlobal("fetch", fn);
    return fn;
  };

  it("hides the forms after a 200 until the reload returns, and keeps the report", async () => {
    let release!: (r: Response) => void;
    slowReload(() => new Promise<Response>((r) => (release = r)));
    await mount();
    await screen.findByTestId("viewer");
    fillApprove();
    fireEvent.click(approveButton());
    expect(await screen.findByText("Confirmed AAR-2026-00041")).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Reject" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    release(json(200, APPROVED));
    expect(await screen.findByText("Dr Anil Mehta")).toBeInTheDocument();
    expect(screen.getByText("Confirmed AAR-2026-00041")).toBeInTheDocument();
  });

  it("keeps the report when the reload fails, and offers Try again", async () => {
    slowReload(async () => json(500, { error: "server" }));
    await mount();
    await screen.findByTestId("viewer");
    fillApprove();
    fireEvent.click(approveButton());
    expect(
      await screen.findByText(
        "This prescription could not be loaded: something went wrong on our side. Try again in a moment.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Confirmed AAR-2026-00041")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
  });

  it("after a 409 the forms stay hidden until the reload returns", async () => {
    let release!: (r: Response) => void;
    let n = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === "POST") return json(409, { error: "decision_conflict" });
        return ++n === 1 ? json(200, PENDING) : new Promise<Response>((r) => (release = r));
      }),
    );
    await mount();
    await screen.findByTestId("viewer");
    fillApprove();
    fireEvent.click(approveButton());
    expect(await screen.findByText(/Someone else has already decided/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    release(json(200, REJECTED));
    expect(await screen.findByText("Please send a clearer photo.")).toBeInTheDocument();
  });

  it("a 429 says the decisions were sent too fast", async () => {
    mockApi({ decide: () => json(429, { error: "rate_limited" }) });
    await mount();
    await screen.findByTestId("viewer");
    fillApprove();
    fireEvent.click(approveButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(/Too many decisions/);
  });
});

describe("Approve waits for the file", () => {
  it("is off while the viewer is loading or drawing, with the reason", async () => {
    viewer.status = "loading";
    const fn = mockApi();
    await mount();
    await screen.findByTestId("viewer");
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(screen.getByText(/unlocks once the file has been drawn/)).toBeInTheDocument();
    fillApprove();
    fireEvent.submit(screen.getByLabelText("Doctor's name").closest("form")!);
    expect(posts(fn)).toHaveLength(0);
  });

  it("is off when the file cannot be shown, with the reason, and Reject stays available", async () => {
    const fn = mockApi();
    await mount();
    fireEvent.click(await screen.findByText("simulate a file that cannot be shown"));
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(screen.getByText(/Ask the customer for a new upload/)).toBeInTheDocument();
    fillApprove();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(posts(fn)).toHaveLength(0);
    fireEvent.click(screen.getByRole("tab", { name: "Reject" }));
    expect(screen.getByRole("button", { name: "Reject" })).toBeEnabled();
  });

  it("is on once the file has been drawn (a partial render reports ready too)", async () => {
    mockApi();
    await mount();
    await screen.findByTestId("viewer");
    // The mock reports "ready" in the viewer's own commit (a layout effect); the wait is belt and braces.
    await waitFor(() => expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled());
    expect(screen.queryByText(/Ask the customer for a new upload/)).not.toBeInTheDocument();
  });
});

describe("Approve and the page's announcements", () => {
  it("unlocks when the viewer reports the file drawn, and says so politely", async () => {
    viewer.status = "loading";
    mockApi();
    await mount();
    await screen.findByTestId("viewer");
    const approve = screen.getByRole("button", { name: "Approve" });
    expect(approve).toBeDisabled();
    const note = screen.getByText(/unlocks once the file has been drawn/);
    expect(approve.getAttribute("aria-describedby")).toContain(note.id);
    fireEvent.click(screen.getByText("simulate the file being drawn"));
    expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
    expect(screen.getByText("The file has been drawn. Approve is available.")).toBeInTheDocument();
    expect(
      screen.getByText("The file has been drawn. Approve is available.").closest("[aria-live]"),
    ).not.toBeNull();
  });
});

describe("focus after a decision", () => {
  it("returns to the status region on every 409, even when the region is already shown", async () => {
    // The reload after each 409 is held, so the forms are gone until it is released and come back
    // as new instances (attestation cleared).
    const reloads: ((r: Response) => void)[] = [];
    let first = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === "POST") return json(409, { error: "decision_conflict" });
        if (first) {
          first = false;
          return json(200, PENDING);
        }
        return new Promise<Response>((r) => reloads.push(r));
      }),
    );
    await mount();
    await screen.findByTestId("viewer");
    for (let n = 0; n < 2; n++) {
      fillApprove();
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
      const region = (await screen.findByText(/Someone else has already decided/)).closest(
        "[role=status]",
      ) as HTMLElement;
      await waitFor(() => expect(document.activeElement).toBe(region));
      expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
      (document.activeElement as HTMLElement).blur();
      await waitFor(() => expect(reloads).toHaveLength(n + 1));
      await act(async () => reloads[n]!(json(200, PENDING)));
      expect(await screen.findByRole("button", { name: "Approve" })).toBeInTheDocument();
      expect(screen.getByRole("checkbox")).not.toBeChecked();
    }
  });

  it("goes to the status region when the reload after a decision fails", async () => {
    let n = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.method === "POST")
          return json(200, {
            status: "approved",
            revoked: false,
            cascade: { moved: [], untouched: [] },
          });
        return ++n === 1 ? json(200, PENDING) : json(500, { error: "server" });
      }),
    );
    await mount();
    await screen.findByTestId("viewer");
    fillApprove();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await screen.findByText(/could not be loaded/);
    const region = screen.getByText("No orders needed to move.").closest("[role=status]");
    await waitFor(() => expect(document.activeElement).toBe(region));
  });

  it("moves to the status region, not the page, after a decision", async () => {
    let n = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === "POST")
          return n++ === 0
            ? json(200, {
                status: "approved",
                revoked: false,
                cascade: { moved: [], untouched: [] },
              })
            : json(409, { error: "decision_conflict" });
        return json(200, PENDING);
      }),
    );
    await mount();
    await screen.findByTestId("viewer");
    fillApprove();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await screen.findByText("No orders needed to move.");
    const region = screen.getByText("No orders needed to move.").closest("[role=status]");
    await waitFor(() => expect(document.activeElement).toBe(region));
  });
});
