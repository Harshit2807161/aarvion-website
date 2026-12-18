import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SIGNED_IN_EVENT } from "@/components/auth/events";
import { fetchSessionState } from "@/components/auth/session-state";
import { LiveRegion, announce } from "@/components/feedback/live-region";
import { Toaster, toast } from "@/components/feedback/toast";
import { ACCOUNT_COPY as C } from "./account-copy";
import { type AccountRead, AccountFailed, useAccountView } from "./use-account-view";

vi.mock("@/components/auth/session-state", () => ({ fetchSessionState: vi.fn() }));
const session = vi.mocked(fetchSessionState);
const read = vi.fn<(signal: AbortSignal) => Promise<AccountRead<string>>>();

const IDS = { heading: "h", failed: "f" };
const live = () => document.getElementById("live")!;
const signIn = () => act(async () => void window.dispatchEvent(new Event(SIGNED_IN_EVENT)));

function Page() {
  const { view, retry } = useAccountView(read, IDS);
  if (view.kind === "loading") return <p>loading</p>;
  if (view.kind === "out") return <p>signed out</p>;
  if (view.kind === "failed") return <AccountFailed id={IDS.failed} onRetry={retry} />;
  return (
    <h2 id={IDS.heading} tabIndex={-1}>
      {view.data}
    </h2>
  );
}
const renderPage = () =>
  render(
    <>
      <Page />
      <Toaster />
      <LiveRegion />
    </>,
  );

beforeEach(() => {
  vi.resetAllMocks();
});

describe("useAccountView", () => {
  it("asks the session first and reads nothing for a signed-out visitor; a 401 is signed out", async () => {
    session.mockResolvedValue({ state: "out" });
    const { unmount } = renderPage();
    expect(await screen.findByText("signed out")).toBeInTheDocument();
    expect(read).not.toHaveBeenCalled();
    unmount();
    session.mockResolvedValue({ state: "in", name: "A", id: "aaa" });
    read.mockResolvedValue({ ok: false, error: "unauthenticated" });
    renderPage();
    expect(await screen.findByText("signed out")).toBeInTheDocument();
  });

  it("fails closed when the session has no user id: nothing personal is read or shown", async () => {
    session.mockResolvedValue({ state: "in", name: "A" });
    renderPage();
    expect(await screen.findByText(C.failed)).toBeInTheDocument();
    expect(read).not.toHaveBeenCalled();
  });

  it("speaks every failure, and Try again puts focus in the result", async () => {
    session.mockResolvedValue({ state: "unknown" });
    renderPage();
    await screen.findByText(C.failed);
    await waitFor(() => expect(live()).toHaveTextContent(C.failed));
    act(() => announce(""));
    await userEvent.click(screen.getByRole("button", { name: C.retry }));
    await waitFor(() => expect(document.getElementById(IDS.failed)).toHaveFocus());
    await waitFor(() => expect(live()).toHaveTextContent(C.failed));
    session.mockResolvedValue({ state: "in", name: "A", id: "aaa" });
    read.mockResolvedValue({ ok: true, data: "Asha" });
    await userEvent.click(screen.getByRole("button", { name: C.retry }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Asha" })).toHaveFocus());
  });

  it("another user signing in in place clears the live region and the toast; the same user does not", async () => {
    session.mockResolvedValue({ state: "in", name: "A", id: "aaa" });
    read.mockResolvedValue({ ok: true, data: "Asha" });
    renderPage();
    await screen.findByRole("heading", { name: "Asha" });
    act(() => toast("Saved for Asha"));
    await waitFor(() => expect(live()).toHaveTextContent("Saved for Asha"));
    await signIn();
    expect(live()).toHaveTextContent("Saved for Asha");
    session.mockResolvedValue({ state: "in", name: "B", id: "bbb" });
    read.mockResolvedValue({ ok: true, data: "Bo" });
    await signIn();
    await screen.findByRole("heading", { name: "Bo" });
    expect(live()).toHaveTextContent("");
    await waitFor(() => expect(document.querySelector(".toast")).toBeNull());
  });

  it("a page restored from the back/forward cache hides the data and the live region, then reloads", async () => {
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    try {
      session.mockResolvedValue({ state: "in", name: "A", id: "aaa" });
      read.mockResolvedValue({ ok: true, data: "Asha" });
      renderPage();
      await screen.findByRole("heading", { name: "Asha" });
      act(() => toast("Saved for Asha"));
      await waitFor(() => expect(live()).toHaveTextContent("Saved for Asha"));
      await act(async () => {}); // effects flushed: the watch knows the data shows
      act(
        () => void window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })),
      );
      // Synchronously: no answer from the network is awaited before the data goes.
      expect(screen.queryByText("Asha")).toBeNull();
      expect(screen.getByText("loading")).toBeInTheDocument();
      expect(live()).toHaveTextContent("");
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      reload.mockRestore();
    }
  });
});
