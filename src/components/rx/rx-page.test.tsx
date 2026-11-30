import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { findClaims } from "../../../tests/helpers/claims";
import { rxListItem } from "../../../tests/helpers/rx-list-item";
import { SIGNED_IN_EVENT } from "@/components/auth/events";
import { fetchSessionState } from "@/components/auth/session-state";
import { EmptyState } from "@/components/shell/empty-state";
import type { RxListItem } from "./rx-api";
import { listRx } from "./rx-api";
import { RX_PAGE_COPY as C } from "./rx-page-copy";
import { RxEmptyList, RxPage } from "./rx-page";

const openLogin = vi.hoisted(() => vi.fn());
vi.mock("@/components/auth/account-pill", () => ({ openLogin }));
vi.mock("@/components/auth/session-state", () => ({ fetchSessionState: vi.fn() }));
const session = vi.mocked(fetchSessionState);
vi.mock("./rx-api", () => ({ listRx: vi.fn() }));
const list = vi.mocked(listRx);

const ITEMS: RxListItem[] = [
  rxListItem({ id: "000000000000000000000001", uploadedAt: "2026-11-12T20:00:00.000Z" }),
  rxListItem({
    id: "000000000000000000000002",
    patientName: "Priya Sharma",
    kind: "pdf",
    pages: 2,
    status: "approved",
    validUntilDay: "2027-05-11",
  }),
  rxListItem({
    id: "000000000000000000000003",
    status: "expired",
    expiredOnDay: "2026-08-28",
  }),
  rxListItem({
    id: "000000000000000000000004",
    status: "rejected",
    rejection: { reason: "incomplete", note: "Please include the stamp." },
  }),
];

const signedIn = (items: RxListItem[]) => {
  session.mockResolvedValue({ state: "in", name: "Asha" });
  list.mockResolvedValue({ ok: true, items });
};
const text = () => document.body.textContent!.replace(/\s+/g, " ");

beforeEach(() => {
  vi.resetAllMocks();
});

describe("RxPage", () => {
  it("is busy while it asks, and never asks for the list when signed out", async () => {
    session.mockResolvedValue({ state: "out" });
    const { container } = render(<RxPage />);
    expect(container.querySelector("[aria-busy=true]")).toHaveTextContent(C.loading);
    expect(await screen.findByRole("heading", { name: C.signInTitle })).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
  });

  it("shows the sign-in panel on a 401; Sign in opens the dialog for this page", async () => {
    session.mockResolvedValue({ state: "in", name: null });
    list.mockResolvedValue({ ok: false, error: "unauthenticated" });
    render(<RxPage />);
    const link = await screen.findByRole("link", { name: C.signIn });
    expect(screen.getByText(C.signInBody)).toBeInTheDocument();
    expect(link).toHaveAttribute("href", "/login?next=%2Faccount%2Fprescriptions");
    await userEvent.click(link);
    expect(openLogin).toHaveBeenCalledWith("/account/prescriptions");
  });

  it("re-reads the list after a sign-in", async () => {
    session.mockResolvedValue({ state: "out" });
    render(<RxPage />);
    await screen.findByRole("heading", { name: C.signInTitle });
    signedIn(ITEMS);
    await act(async () => void window.dispatchEvent(new Event(SIGNED_IN_EVENT)));
    expect(await screen.findAllByRole("listitem")).toHaveLength(4);
    expect(text()).toContain("Approved · valid until 11 May 2027");
    // M2: the panel's Sign in is gone, so focus lands on the list's heading, not the header pill.
    expect(screen.getByRole("heading", { level: 2, name: C.title })).toHaveFocus();
  });

  it("offers a retry when the session or the list cannot be read", async () => {
    session.mockResolvedValue({ state: "unknown" });
    render(<RxPage />);
    expect(await screen.findByText(C.loadFailed)).toBeInTheDocument();
    signedIn([]);
    await userEvent.click(screen.getByRole("button", { name: C.retry }));
    expect(await screen.findByRole("heading", { name: C.emptyTitle })).toBeInTheDocument();
  });

  it("keeps the list with a note when a re-read fails, and shows no Upload another yet", async () => {
    signedIn(ITEMS.slice(0, 1));
    render(<RxPage />);
    await screen.findAllByRole("listitem");
    list.mockResolvedValue({ ok: false, error: "network" });
    await act(async () => void window.dispatchEvent(new Event(SIGNED_IN_EVENT)));
    expect(await screen.findByText(C.loadFailed)).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    signedIn(ITEMS);
    await userEvent.click(screen.getByRole("button", { name: C.retry }));
    await vi.waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(4));
    expect(screen.queryByText(C.loadFailed)).toBeNull();
    // The rejected item's Upload another comes with the form (next part).
    expect(screen.queryByRole("button", { name: C.uploadAnother })).toBeNull();
  });

  it("makes no banned claim", async () => {
    signedIn(ITEMS);
    render(<RxPage />);
    await screen.findAllByRole("listitem");
    expect(findClaims(text())).toEqual([]);
  });

  it("draws the empty list with EmptyState's class structure (drift)", () => {
    // Tag and class skeleton; the compact list adds `empty--compact` and titles with an h3.
    const shape = (el: Element): unknown => ({
      tag: el.tagName === "H3" ? "H2" : el.tagName,
      cls: [...el.classList].filter((c) => c !== "empty--compact").sort(),
      kids: [...el.children].map(shape),
    });
    const shared = render(<EmptyState count="0" title={C.emptyTitle} />).container
      .firstElementChild!;
    const local = render(<RxEmptyList />).container.firstElementChild!;
    expect(local).toHaveClass("empty", "empty--compact");
    expect(local.querySelector("h3")).toHaveTextContent(C.emptyTitle);
    expect(shape(local)).toEqual(shape(shared));
  });
});
