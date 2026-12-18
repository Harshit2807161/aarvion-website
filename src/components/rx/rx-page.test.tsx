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
import { RX_COPY } from "./rx-copy";
import { RX_PAGE_COPY as C } from "./rx-page-copy";
import { RxEmptyList, RxPage } from "./rx-page";
import type { RxUploadFormProps } from "./rx-upload-form";

const announce = vi.hoisted(() => vi.fn());
const clearAnnouncement = vi.hoisted(() => vi.fn());
vi.mock("@/components/feedback/live-region", () => ({ announce, clearAnnouncement }));
const openLogin = vi.hoisted(() => vi.fn());
vi.mock("@/components/auth/account-pill", () => ({ openLogin }));
vi.mock("@/components/auth/session-state", () => ({ fetchSessionState: vi.fn() }));
const session = vi.mocked(fetchSessionState);
vi.mock("./rx-api", () => ({ listRx: vi.fn() }));
const list = vi.mocked(listRx);

// The form is R6's (its own tests); here a stand-in that reports one upload.
const UPLOADED = rxListItem({ id: "aaaaaaaaaaaaaaaaaaaaaaaa", patientName: "Meera Iyer" });
function StubForm({ onUploaded, onCancel }: RxUploadFormProps) {
  return (
    <form id="rx-form">
      <button type="button" onClick={() => onUploaded(UPLOADED)}>
        stub send
      </button>
      <button type="button" onClick={onCancel}>
        stub cancel
      </button>
    </form>
  );
}
vi.mock("./load-rx-upload-form", () => ({ loadRxUploadForm: () => Promise.resolve(StubForm) }));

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
  session.mockResolvedValue({ state: "in", name: "Asha", id: "aaa" });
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
    session.mockResolvedValue({ state: "in", name: null, id: "aaa" });
    list.mockResolvedValue({ ok: false, error: "unauthenticated" });
    render(<RxPage />);
    const link = await screen.findByRole("link", { name: C.signIn });
    expect(screen.getByText(C.signInBody)).toBeInTheDocument();
    expect(link).toHaveAttribute("href", "/login?next=%2Faccount%2Fprescriptions");
    await userEvent.click(link);
    expect(openLogin).toHaveBeenCalledWith("/account/prescriptions", {
      returnFocusId: "rx-heading",
    });
  });

  it("drops the list for the sign-in panel when the session ends in another tab (Review Focus 4)", async () => {
    signedIn(ITEMS.slice(0, 2));
    render(<RxPage />);
    await screen.findAllByRole("listitem");
    expect(text()).toContain("Asha Rao");
    await userEvent.click(screen.getByRole("button", { name: C.upload }));
    await screen.findByRole("button", { name: "stub send" });
    session.mockResolvedValue({ state: "out" });
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(await screen.findByRole("heading", { name: C.signInTitle })).toBeInTheDocument();
    expect(text()).not.toContain("Asha Rao");
    expect(text()).not.toContain("Priya Sharma");
    expect(document.getElementById("rx-form")).toBeNull();
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
  });

  it("clears the live region when the session ends, so no patient name is left to read", async () => {
    signedIn([]);
    render(<RxPage />);
    await screen.findByRole("heading", { name: C.emptyTitle });
    await userEvent.click(screen.getByRole("button", { name: C.upload }));
    await userEvent.click(await screen.findByRole("button", { name: "stub send" }));
    expect(announce).toHaveBeenCalledWith(RX_COPY.sentFor("Meera Iyer"));
    expect(clearAnnouncement).not.toHaveBeenCalled();
    session.mockResolvedValue({ state: "out" });
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    await screen.findByRole("heading", { name: C.signInTitle });
    expect(clearAnnouncement).toHaveBeenCalledTimes(1);
    expect(text()).not.toContain("Meera Iyer");
  });

  it("treats another user's session as signed out, and the same user as no change", async () => {
    session.mockResolvedValue({ state: "in", name: "Asha", id: "aaa" });
    list.mockResolvedValue({ ok: true, items: ITEMS.slice(0, 2) });
    render(<RxPage />);
    await screen.findAllByRole("listitem");
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    session.mockResolvedValue({ state: "in", name: "Bo", id: "bbb" });
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(await screen.findByRole("heading", { name: C.signInTitle })).toBeInTheDocument();
    expect(text()).not.toContain("Asha Rao");
    expect(clearAnnouncement).toHaveBeenCalled();
  });

  it("does not watch the session until the list shows, and ignores an unknown answer", async () => {
    session.mockResolvedValue({ state: "out" });
    render(<RxPage />);
    await screen.findByRole("heading", { name: C.signInTitle });
    session.mockClear();
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(session).not.toHaveBeenCalled();
  });

  it("keeps the list when the session check cannot be answered", async () => {
    signedIn(ITEMS.slice(0, 1));
    render(<RxPage />);
    await screen.findAllByRole("listitem");
    session.mockResolvedValue({ state: "unknown" });
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });

  it("re-reads the list after a sign-in", async () => {
    session.mockResolvedValue({ state: "out" });
    render(<RxPage />);
    await screen.findByRole("heading", { name: C.signInTitle });
    signedIn(ITEMS);
    await act(async () => void window.dispatchEvent(new Event(SIGNED_IN_EVENT)));
    expect(await screen.findByRole("button", { name: C.upload })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
    expect(text()).toContain("Approved · valid until 11 May 2027");
    // M2: the panel's Sign in is gone, so focus lands on the list's heading, not the header pill.
    expect(screen.getByRole("heading", { level: 2, name: C.title })).toHaveFocus();
  });

  it("keeps the list and an open form when a re-read after sign-in fails (M4)", async () => {
    signedIn(ITEMS.slice(0, 1));
    render(<RxPage />);
    await screen.findAllByRole("listitem");
    await userEvent.click(screen.getByRole("button", { name: C.upload }));
    await screen.findByRole("button", { name: "stub send" });
    list.mockResolvedValue({ ok: false, error: "network" });
    await act(async () => void window.dispatchEvent(new Event(SIGNED_IN_EVENT)));
    expect(await screen.findByText(C.loadFailed)).toBeInTheDocument();
    expect(document.getElementById("rx-form")).not.toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    signedIn(ITEMS.slice(0, 2));
    await userEvent.click(screen.getByRole("button", { name: C.retry }));
    await vi.waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(2));
    expect(screen.queryByText(C.loadFailed)).toBeNull();
    expect(document.getElementById("rx-form")).not.toBeNull();
  });

  it("offers a retry when the session or the list cannot be read", async () => {
    session.mockResolvedValue({ state: "unknown" });
    render(<RxPage />);
    expect(await screen.findByText(C.loadFailed)).toBeInTheDocument();
    signedIn([]);
    await userEvent.click(screen.getByRole("button", { name: C.retry }));
    expect(await screen.findByRole("heading", { name: C.emptyTitle })).toBeInTheDocument();
  });

  it("Try again puts focus in the result, and every failure is announced", async () => {
    session.mockResolvedValue({ state: "unknown" });
    render(<RxPage />);
    await userEvent.click(await screen.findByRole("button", { name: C.retry }));
    await vi.waitFor(() => expect(document.activeElement?.id).toBe("rx-failed"));
    expect(announce.mock.calls.filter(([m]) => m === C.loadFailed)).toHaveLength(2);
    signedIn([]);
    await userEvent.click(screen.getByRole("button", { name: C.retry }));
    await vi.waitFor(() => expect(document.activeElement?.id).toBe("rx-heading"));
  });

  it("toggles the form and moves focus to its heading", async () => {
    signedIn([]);
    render(<RxPage />);
    expect(await screen.findByRole("heading", { name: C.emptyTitle })).toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: C.upload });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    // M3: it names the form only while the form exists.
    expect(toggle).not.toHaveAttribute("aria-controls");
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("heading", { name: C.formTitle })).toHaveFocus();
    await screen.findByRole("button", { name: "stub cancel" });
    expect(toggle).toHaveAttribute("aria-controls", "rx-form");
    expect(document.getElementById("rx-form")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "stub cancel" }));
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).not.toHaveAttribute("aria-controls");
    expect(toggle).toHaveFocus();
  });

  it("an upload prepends the item, closes the form and says so", async () => {
    signedIn(ITEMS.slice(0, 1));
    render(<RxPage />);
    await screen.findAllByRole("listitem");
    await userEvent.click(screen.getByRole("button", { name: C.upload }));
    await userEvent.click(await screen.findByRole("button", { name: "stub send" }));
    const titles = screen.getAllByRole("listitem").map((li) => li.querySelector(".rx-title"));
    expect(titles.map((t) => t?.textContent)).toEqual(["Meera Iyer", "Asha Rao"]);
    expect(document.getElementById("rx-form")).toBeNull();
    expect(screen.getByRole("button", { name: C.upload })).toHaveFocus();
    expect(announce).toHaveBeenCalledWith(RX_COPY.sentFor("Meera Iyer"));
  });

  it("Upload another opens the form", async () => {
    signedIn(ITEMS.slice(3));
    render(<RxPage />);
    await userEvent.click(await screen.findByRole("button", { name: C.uploadAnother }));
    expect(screen.getByRole("heading", { name: C.formTitle })).toHaveFocus();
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

describe("RxPage: who (P12 M1)", () => {
  it("a session without a user id is a failure: the list is never asked for", async () => {
    session.mockResolvedValue({ state: "in", name: "Asha" });
    render(<RxPage />);
    expect(await screen.findByText(C.loadFailed)).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
  });

  it("another user signing in in place clears what was spoken for the first", async () => {
    session.mockResolvedValue({ state: "in", name: "Asha", id: "aaa" });
    list.mockResolvedValue({ ok: true, items: ITEMS.slice(0, 1) });
    render(<RxPage />);
    await screen.findAllByRole("listitem");
    await act(async () => void window.dispatchEvent(new Event(SIGNED_IN_EVENT)));
    expect(clearAnnouncement).not.toHaveBeenCalled();
    session.mockResolvedValue({ state: "in", name: "Bo", id: "bbb" });
    list.mockResolvedValue({ ok: true, items: ITEMS.slice(1, 2) });
    await act(async () => void window.dispatchEvent(new Event(SIGNED_IN_EVENT)));
    expect(clearAnnouncement).toHaveBeenCalledTimes(1);
  });
});

describe("RxPage: a back/forward-cache restore (P12 I1)", () => {
  it("drops the list for the loading state at once, clears the live region and reloads", async () => {
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    try {
      signedIn(ITEMS.slice(0, 1));
      render(<RxPage />);
      await screen.findAllByRole("listitem");
      await act(async () => {}); // effects flushed: the watch knows the list shows
      act(
        () => void window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })),
      );
      expect(screen.queryAllByRole("listitem")).toHaveLength(0);
      expect(document.querySelector("[aria-busy=true]")).toHaveTextContent(C.loading);
      expect(screen.queryByRole("heading", { name: C.signInTitle })).toBeNull();
      expect(clearAnnouncement).toHaveBeenCalled();
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      reload.mockRestore();
    }
  });
});
