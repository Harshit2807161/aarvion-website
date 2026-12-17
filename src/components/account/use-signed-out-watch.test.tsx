import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchSessionState } from "@/components/auth/session-state";
import { useSignedOutWatch } from "./use-signed-out-watch";

vi.mock("@/components/auth/session-state", () => ({ fetchSessionState: vi.fn() }));
const session = vi.mocked(fetchSessionState);

const show = () => document.dispatchEvent(new Event("visibilitychange"));

beforeEach(() => {
  vi.resetAllMocks();
});

describe("useSignedOutWatch", () => {
  it("calls back once when the tab becomes visible and nobody is signed in", async () => {
    session.mockResolvedValue({ state: "out" });
    const onOut = vi.fn();
    renderHook(() => useSignedOutWatch(onOut, true));
    await act(async () => show());
    expect(onOut).toHaveBeenCalledTimes(1);
  });

  it("asks nothing when a tab is hidden, and asks again once it is visible", async () => {
    session.mockResolvedValue({ state: "out" });
    const onOut = vi.fn();
    renderHook(() => useSignedOutWatch(onOut, true));
    const state = vi.spyOn(document, "visibilityState", "get");
    try {
      state.mockReturnValue("hidden");
      await act(async () => show());
      expect(session).not.toHaveBeenCalled();
      expect(onOut).not.toHaveBeenCalled();
      state.mockReturnValue("visible");
      await act(async () => show());
      expect(session).toHaveBeenCalledTimes(1);
      expect(onOut).toHaveBeenCalledTimes(1);
    } finally {
      state.mockRestore();
    }
  });

  it("does nothing for unknown or in", async () => {
    const onOut = vi.fn();
    renderHook(() => useSignedOutWatch(onOut, true));
    session.mockResolvedValueOnce({ state: "unknown" });
    await act(async () => show());
    session.mockResolvedValueOnce({ state: "in", name: "Asha" });
    await act(async () => show());
    expect(session).toHaveBeenCalledTimes(2);
    expect(onOut).not.toHaveBeenCalled();
  });

  it("keeps one request in flight across repeated focus events", async () => {
    let settle!: (s: { state: "out" }) => void;
    session.mockReturnValue(new Promise((r) => (settle = r)));
    const onOut = vi.fn();
    renderHook(() => useSignedOutWatch(onOut, true));
    act(() => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("focus"));
    });
    expect(session).toHaveBeenCalledTimes(1);
    await act(async () => settle({ state: "out" }));
    expect(onOut).toHaveBeenCalledTimes(1);
    session.mockResolvedValue({ state: "in", name: null });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(session).toHaveBeenCalledTimes(2);
  });

  it("asks nothing while disabled or after unmount", async () => {
    session.mockResolvedValue({ state: "out" });
    const onOut = vi.fn();
    const { rerender, unmount } = renderHook(({ on }) => useSignedOutWatch(onOut, on), {
      initialProps: { on: false },
    });
    await act(async () => show());
    expect(session).not.toHaveBeenCalled();
    rerender({ on: true });
    unmount();
    await act(async () => show());
    expect(session).not.toHaveBeenCalled();
  });

  it("drops an answer that arrives after unmount", async () => {
    let settle!: (s: { state: "out" }) => void;
    session.mockReturnValue(new Promise((r) => (settle = r)));
    const onOut = vi.fn();
    const { unmount } = renderHook(() => useSignedOutWatch(onOut, true));
    act(() => show());
    unmount();
    await act(async () => settle({ state: "out" }));
    expect(onOut).not.toHaveBeenCalled();
  });

  it("calls the latest callback", async () => {
    session.mockResolvedValue({ state: "out" });
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(({ cb }) => useSignedOutWatch(cb, true), {
      initialProps: { cb: first },
    });
    rerender({ cb: second });
    await act(async () => show());
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  describe("who is signed in", () => {
    it("a different user than the page loaded with counts as signed out", async () => {
      session.mockResolvedValue({ state: "in", name: "B", id: "bbb" });
      const onOut = vi.fn();
      renderHook(() => useSignedOutWatch(onOut, true, "aaa"));
      await act(async () => show());
      expect(session).toHaveBeenCalledTimes(1);
      expect(onOut).toHaveBeenCalledTimes(1);
    });

    it("the same user changes nothing", async () => {
      session.mockResolvedValue({ state: "in", name: "A", id: "aaa" });
      const onOut = vi.fn();
      renderHook(() => useSignedOutWatch(onOut, true, "aaa"));
      await act(async () => show());
      expect(onOut).not.toHaveBeenCalled();
    });

    it("without a loaded id, the first user seen is the baseline", async () => {
      const onOut = vi.fn();
      renderHook(() => useSignedOutWatch(onOut, true));
      session.mockResolvedValueOnce({ state: "in", name: "A", id: "aaa" });
      await act(async () => show());
      session.mockResolvedValueOnce({ state: "in", name: "A", id: "aaa" });
      await act(async () => show());
      expect(onOut).not.toHaveBeenCalled();
      session.mockResolvedValueOnce({ state: "in", name: "B", id: "bbb" });
      await act(async () => show());
      expect(onOut).toHaveBeenCalledTimes(1);
    });

    it("an answer with no id never counts as a different user", async () => {
      session.mockResolvedValue({ state: "in", name: "A" });
      const onOut = vi.fn();
      renderHook(() => useSignedOutWatch(onOut, true, "aaa"));
      await act(async () => show());
      expect(onOut).not.toHaveBeenCalled();
    });
  });

  describe("a page restored from the back/forward cache (I1)", () => {
    /** happy-dom drops `persisted` from `PageTransitionEvent`'s init (as checkout-flow.test does). */
    const pageshow = (persisted: boolean) =>
      act(() => void window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted })));

    it("hides the data at once and reloads; a normal show does neither", () => {
      const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
      try {
        const onOut = vi.fn();
        const onRestore = vi.fn();
        renderHook(() => useSignedOutWatch(onOut, true, "aaa", onRestore));
        pageshow(false);
        expect(onRestore).not.toHaveBeenCalled();
        expect(reload).not.toHaveBeenCalled();
        pageshow(true);
        expect(onRestore).toHaveBeenCalledTimes(1);
        expect(reload).toHaveBeenCalledTimes(1);
        // It asks nothing first: a restored page never waits on the network to hide.
        expect(session).not.toHaveBeenCalled();
        expect(onOut).not.toHaveBeenCalled();
      } finally {
        reload.mockRestore();
      }
    });

    it("without a restore callback it hides through onSignedOut; with nothing shown it only reloads", () => {
      const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
      try {
        const onOut = vi.fn();
        const { rerender } = renderHook(({ on }) => useSignedOutWatch(onOut, on, "aaa"), {
          initialProps: { on: true },
        });
        pageshow(true);
        expect(onOut).toHaveBeenCalledTimes(1);
        rerender({ on: false });
        pageshow(true);
        expect(onOut).toHaveBeenCalledTimes(1);
        expect(reload).toHaveBeenCalledTimes(2);
      } finally {
        reload.mockRestore();
      }
    });
  });
});
