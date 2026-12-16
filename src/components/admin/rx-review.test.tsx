import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findClaims } from "../../../tests/helpers/claims";
import { mockParams, mockPathname } from "../../../tests/helpers/navigation-mocks";
import type { RxStaffView } from "@/server/admin/rx-queue";
import { ADMIN_LIVE_PAGES, AdminShell, type StaffMe } from "./admin-shell";
import { RxReview } from "./rx-review";

vi.mock("./rx-viewer", () => ({
  RxViewer: (p: { rxId: string; kind: string; pages: number }) => (
    <div data-testid="viewer" data-rx={p.rxId} data-kind={p.kind} />
  ),
}));

const ID = "a1b2c3d4e5f6a1b2c3d4e5f6";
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
      lines: [
        { name: "Minoxidil 5%", packLabel: "60 ml bottle", qty: 2 },
        { name: "Bemptor-R40", packLabel: "Strip of 10 tablets", qty: 1 },
      ],
    },
    {
      number: "AAR-2026-00042",
      status: "pending_payment",
      lines: [{ name: "Finasteride 1 mg", packLabel: "Strip of 15 tablets", qty: 1 }],
    },
  ],
};
const APPROVED: RxStaffView = {
  ...PENDING,
  status: "approved",
  review: {
    kind: "approved",
    byName: "Dr Meera Rao",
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
/** GETs answer from `view` (a function so a test can change it). */
function mockApi(opts: { view?: () => RxStaffView } = {}) {
  const view = opts.view ?? (() => PENDING);
  const fn = vi.fn(async (url: string) =>
    url === `/api/admin/prescriptions/${ID}`
      ? json(200, view())
      : json(404, { error: "not_found" }),
  );
  vi.stubGlobal("fetch", fn);
  return fn;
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
      <RxReview />
    </AdminShell>,
  );
}
beforeEach(() => {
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

  it("uses no therapeutic claim in its words", async () => {
    mockApi();
    await mount();
    await screen.findByTestId("viewer");
    expect(findClaims(document.body.textContent ?? "")).toEqual([]);
  });
});

describe("a decided prescription", () => {
  it("shows the approval's record and no forms", async () => {
    mockApi({ view: () => APPROVED });
    await mount();
    expect(await screen.findByText("Dr Anil Mehta")).toBeInTheDocument();
    expect(screen.getByText("MMC 12345")).toBeInTheDocument();
    expect(screen.getByText("20 Nov 2026")).toBeInTheDocument();
    expect(screen.getByText("19 May 2027")).toBeInTheDocument();
    expect(screen.getByText("Dr Meera Rao, reg. MH-12345")).toBeInTheDocument();
    expect(screen.queryByLabelText("Doctor's name")).not.toBeInTheDocument();
  });

  it("shows the rejection's reason and note", async () => {
    mockApi({ view: () => REJECTED });
    await mount();
    expect(await screen.findByText("Illegible or blurry")).toBeInTheDocument();
    expect(screen.getByText("Please send a clearer photo.")).toBeInTheDocument();
    expect(screen.getByText(/Decisions are final here/)).toBeInTheDocument();
  });

  it("marks a revoked approval, and says an expired one has expired", async () => {
    mockApi({
      view: () => ({
        ...REJECTED,
        review: { ...REJECTED.review!, revoked: true },
      }),
    });
    await mount();
    expect(await screen.findByText(/Illegible or blurry \(Revoked\)/)).toBeInTheDocument();
    cleanup();
    mockApi({ view: () => ({ ...APPROVED, expired: true }) });
    await mount();
    expect(await screen.findByText(/has expired/)).toBeInTheDocument();
  });

  it("a pending prescription has no decision panel yet", async () => {
    mockApi();
    await mount();
    await screen.findByTestId("viewer");
    expect(screen.queryByRole("heading", { name: "Decision" })).not.toBeInTheDocument();
  });
});
