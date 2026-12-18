import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_COPY } from "./admin-copy";
import { RENDER_TIMEOUT_MS, RxViewer } from "./rx-viewer";

/** A generous wait: a loaded CI runner took over 1 s for these. */
const LONG = { timeout: 10_000 };
const bytes = () => new Uint8Array([37, 80, 68, 70]).buffer;
const fetchBytes = vi.hoisted(() => vi.fn());
vi.mock("./admin-api", () => ({ adminFetchBytes: fetchBytes }));

let created: string[];
let revoked: string[];
beforeEach(() => {
  created = [];
  revoked = [];
  let n = 0;
  URL.createObjectURL = vi.fn(() => {
    const u = `blob:test/${++n}`;
    created.push(u);
    return u;
  });
  URL.revokeObjectURL = vi.fn((u: string) => void revoked.push(u));
});
afterEach(() => {
  cleanup();
  fetchBytes.mockReset();
});

const ok = (type: string) => ({ ok: true, data: { bytes: bytes(), type } });

describe("RxViewer (pdf)", () => {
  it("frames the viewer with exactly sandbox=allow-scripts and no referrer", async () => {
    fetchBytes.mockResolvedValue(ok("application/pdf"));
    render(<RxViewer rxId="a1" kind="pdf" pages={2} />);
    const frame = await screen.findByTitle("Prescription file");
    expect(frame.tagName).toBe("IFRAME");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("src")).toBe("/admin-viewer/pdf.html");
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(fetchBytes).toHaveBeenCalledTimes(1);
    expect(fetchBytes).toHaveBeenCalledWith("/api/admin/prescriptions/a1/file");
  });

  it("posts the bytes to the frame on load, transferred, and offers no download", async () => {
    fetchBytes.mockResolvedValue(ok("application/pdf"));
    render(<RxViewer rxId="a1" kind="pdf" pages={1} />);
    const frame = (await screen.findByTitle("Prescription file")) as HTMLIFrameElement;
    const post = vi.fn();
    Object.defineProperty(frame, "contentWindow", { value: { postMessage: post } });
    fireEvent.load(frame);
    expect(post).toHaveBeenCalledTimes(1);
    const [msg, target, transfer] = post.mock.calls[0]!;
    expect(msg).toMatchObject({ type: "render", scale: expect.any(Number) });
    expect(msg.bytes).toBeInstanceOf(ArrayBuffer);
    expect(target).toBe("*");
    expect(transfer).toEqual([msg.bytes]);
    expect(screen.queryByRole("link", { name: /download/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /download/i })).toBeNull();
  });

  it("ignores a message that is not from the frame", async () => {
    fetchBytes.mockResolvedValue(ok("application/pdf"));
    render(<RxViewer rxId="a1" kind="pdf" pages={1} />);
    // The frame appears after the bytes are fetched: wait for it with the file's LONG bound.
    const frame = (await screen.findByTitle("Prescription file", {}, LONG)) as HTMLIFrameElement;
    // The message listener is a passive effect, attached one commit after the frame is in the DOM:
    // a message sent in that gap is lost, so let it attach first.
    await act(async () => {});
    const win = { postMessage: vi.fn() };
    Object.defineProperty(frame, "contentWindow", { value: win });
    const from = (source: unknown, data: unknown, origin = "null") =>
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", { data, source: source as Window, origin }),
        );
      });
    from({}, { type: "error" });
    expect(screen.queryByRole("alert")).toBeNull();
    from(window, { type: "error" });
    expect(screen.queryByRole("alert")).toBeNull();
    // Right window, wrong origin: a sandboxed frame's origin is always "null".
    from(win, { type: "error" }, "https://evil.test");
    expect(screen.queryByRole("alert")).toBeNull();
    from(win, { type: "error" });
    // `act` has flushed the state update, so the alert is there now: no polling to time out.
    expect(screen.getByRole("alert")).toBeTruthy();
  });

  it("shows an error when the file cannot be fetched", async () => {
    fetchBytes.mockResolvedValue({ ok: false, status: 404, error: "not_found" });
    render(<RxViewer rxId="a1" kind="pdf" pages={1} />);
    expect((await screen.findByRole("alert")).textContent).toBe(ADMIN_COPY.viewer.notFound);
    expect(screen.queryByTitle("Prescription file")).toBeNull();
  });

  it("says so when the file route rate-limits, and for any other failure", async () => {
    fetchBytes.mockResolvedValue({ ok: false, status: 429, error: "rate_limited" });
    const { unmount } = render(<RxViewer rxId="a1" kind="pdf" pages={1} />);
    expect((await screen.findByRole("alert")).textContent).toBe(ADMIN_COPY.viewer.rateLimited);
    unmount();
    fetchBytes.mockResolvedValue({ ok: false, status: 0, error: "network" });
    render(<RxViewer rxId="a1" kind="pdf" pages={1} />);
    expect((await screen.findByRole("alert")).textContent).toBe(ADMIN_COPY.viewer.failed);
  });

  describe("tells its parent its status", () => {
    const last = (f: ReturnType<typeof vi.fn>) => f.mock.calls.at(-1)?.[0];
    const reply = (win: unknown, data: unknown) =>
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", { data, source: win as Window, origin: "null" }),
        );
      });

    it("is loading until the PDF frame has drawn, then ready, also for a partial render", async () => {
      const onStatus = vi.fn();
      fetchBytes.mockResolvedValue(ok("application/pdf"));
      render(<RxViewer rxId="a1" kind="pdf" pages={31} onStatus={onStatus} />);
      const frame = (await screen.findByTitle("Prescription file", {}, LONG)) as HTMLIFrameElement;
      expect(last(onStatus)).toBe("loading");
      // The message listener is a passive effect, attached one commit after the frame is in the DOM:
      // a message sent in that gap is lost, so let it attach first.
      await act(async () => {});
      const win = { postMessage: vi.fn() };
      Object.defineProperty(frame, "contentWindow", { value: win });
      reply(win, { type: "rendered", pages: 20, total: 31 });
      await waitFor(() => expect(last(onStatus)).toBe("ready"), LONG);
      expect(screen.getByText(ADMIN_COPY.viewer.truncated(20, 31))).toBeTruthy();
    }, 20_000);

    it.each([
      [0, 5],
      [0, 0],
    ])(
      "a reply of %i pages of %i drew nothing: failed, never ready",
      async (pagesDrawn, total) => {
        const onStatus = vi.fn();
        fetchBytes.mockResolvedValue(ok("application/pdf"));
        render(<RxViewer rxId="a1" kind="pdf" pages={1} onStatus={onStatus} />);
        const frame = (await screen.findByTitle(
          "Prescription file",
          {},
          LONG,
        )) as HTMLIFrameElement;
        // The message listener is a passive effect, attached one commit after the frame is in the DOM:
        // a message sent in that gap is lost, so let it attach first.
        await act(async () => {});
        const win = { postMessage: vi.fn() };
        Object.defineProperty(frame, "contentWindow", { value: win });
        reply(win, { type: "rendered", pages: pagesDrawn, total });
        expect((await screen.findByRole("alert", {}, LONG)).textContent).toBe(
          ADMIN_COPY.viewer.unshown,
        );
        await waitFor(() => expect(last(onStatus)).toBe("failed")); // the report is its own commit
        // Checked once the final status is in, so a late "ready" could not slip past it.
        expect(onStatus).not.toHaveBeenCalledWith("ready");
      },
      20_000,
    );

    it("goes back to loading when the viewer unmounts, so a gate never keeps a stale ready", async () => {
      const onStatus = vi.fn();
      fetchBytes.mockResolvedValue(ok("image/jpeg"));
      const { unmount } = render(<RxViewer rxId="a1" kind="image" pages={1} onStatus={onStatus} />);
      fireEvent.load(await screen.findByAltText("Prescription file", {}, LONG));
      await waitFor(() => expect(last(onStatus)).toBe("ready"), LONG);
      unmount();
      expect(last(onStatus)).toBe("loading");
    }, 20_000);

    it("starts from loading again when the viewer is given another file", async () => {
      const onStatus = vi.fn();
      fetchBytes.mockResolvedValue(ok("image/jpeg"));
      const { rerender } = render(
        <RxViewer rxId="a1" kind="image" pages={1} onStatus={onStatus} />,
      );
      fireEvent.load(await screen.findByAltText("Prescription file", {}, LONG));
      await waitFor(() => expect(last(onStatus)).toBe("ready"), LONG);
      rerender(<RxViewer rxId="a2" kind="image" pages={1} onStatus={onStatus} />);
      await waitFor(() => expect(last(onStatus)).toBe("loading"), LONG);
    }, 20_000);

    it("is failed when the file cannot be fetched", async () => {
      const onStatus = vi.fn();
      fetchBytes.mockResolvedValue({ ok: false, status: 404, error: "not_found" });
      render(<RxViewer rxId="a1" kind="pdf" pages={1} onStatus={onStatus} />);
      await screen.findByRole("alert", {}, LONG);
      await waitFor(() => expect(last(onStatus)).toBe("failed")); // the report is its own commit
    }, 20_000);

    it("an image is ready once it has decoded and failed when it will not", async () => {
      const onStatus = vi.fn();
      fetchBytes.mockResolvedValue(ok("image/jpeg"));
      const { unmount } = render(<RxViewer rxId="a1" kind="image" pages={1} onStatus={onStatus} />);
      const img = await screen.findByAltText("Prescription file", {}, LONG);
      expect(last(onStatus)).toBe("loading");
      fireEvent.load(img);
      await waitFor(() => expect(last(onStatus)).toBe("ready"), LONG);
      unmount();
      const bad = vi.fn();
      render(<RxViewer rxId="a2" kind="image" pages={1} onStatus={bad} />);
      fireEvent.error(await screen.findByAltText("Prescription file", {}, LONG));
      expect((await screen.findByRole("alert", {}, LONG)).textContent).toBe(
        ADMIN_COPY.viewer.unshown,
      );
      await waitFor(() => expect(last(bad)).toBe("failed"));
    }, 20_000);
  });

  async function loaded(props = { rxId: "a1", pages: 2 }) {
    fetchBytes.mockResolvedValue(ok("application/pdf"));
    const view = render(<RxViewer {...props} kind="pdf" />);
    const frame = (await screen.findByTitle("Prescription file")) as HTMLIFrameElement;
    await act(async () => {}); // the message listener is a passive effect: let it attach
    const win = { postMessage: vi.fn() };
    Object.defineProperty(frame, "contentWindow", { value: win });
    fireEvent.load(frame);
    const reply = (data: unknown) =>
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", { data, source: win as unknown as Window, origin: "null" }),
        );
      });
    return { view, frame, win, reply };
  }

  it("shows a drawing status until the frame answers, then clears it", async () => {
    const { reply } = await loaded();
    expect(screen.getByRole("status").textContent).toBe(ADMIN_COPY.viewer.rendering);
    reply({ type: "rendered", pages: 2, total: 2 });
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(screen.queryByText(/Showing the first/)).toBeNull();
  });

  it("says when only the first pages are shown", async () => {
    const { reply } = await loaded();
    reply({ type: "rendered", pages: 20, total: 31 });
    expect(await screen.findByText(ADMIN_COPY.viewer.truncated(20, 31))).toBeTruthy();
  });

  it("gives up on a frame that never answers: the frame goes, an error shows", async () => {
    vi.useFakeTimers();
    try {
      fetchBytes.mockResolvedValue(ok("application/pdf"));
      render(<RxViewer rxId="a1" kind="pdf" pages={1} />);
      await act(async () => {});
      const frame = screen.getByTitle("Prescription file") as HTMLIFrameElement;
      Object.defineProperty(frame, "contentWindow", { value: { postMessage: vi.fn() } });
      fireEvent.load(frame);
      await act(async () => void vi.advanceTimersByTime(RENDER_TIMEOUT_MS - 1));
      expect(screen.queryByRole("alert")).toBeNull();
      await act(async () => void vi.advanceTimersByTime(2));
      expect(screen.getByRole("alert").textContent).toBe(ADMIN_COPY.viewer.unshown);
      expect(screen.queryByTitle("Prescription file")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up on a frame that never even loads", async () => {
    vi.useFakeTimers();
    try {
      fetchBytes.mockResolvedValue(ok("application/pdf"));
      render(<RxViewer rxId="a1" kind="pdf" pages={1} />);
      await act(async () => {});
      expect(screen.getByTitle("Prescription file")).toBeTruthy(); // mounted, no `load` ever fired
      await act(async () => void vi.advanceTimersByTime(RENDER_TIMEOUT_MS + 1));
      expect(screen.getByRole("alert").textContent).toBe(ADMIN_COPY.viewer.unshown);
      expect(screen.queryByTitle("Prescription file")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("never shows the previous prescription after rxId changes, and sends the new bytes", async () => {
    const first = new Uint8Array([1]).buffer;
    const second = new Uint8Array([2]).buffer;
    fetchBytes.mockResolvedValueOnce({ ok: true, data: { bytes: first, type: "application/pdf" } });
    const view = render(<RxViewer rxId="a" kind="pdf" pages={1} />);
    const frameA = (await screen.findByTitle("Prescription file")) as HTMLIFrameElement;
    const postA = vi.fn();
    Object.defineProperty(frameA, "contentWindow", { value: { postMessage: postA } });
    fireEvent.load(frameA);
    expect(postA).toHaveBeenCalledTimes(1);

    let resolveB!: (v: unknown) => void;
    fetchBytes.mockReturnValueOnce(new Promise((r) => (resolveB = r)));
    view.rerender(<RxViewer rxId="b" kind="pdf" pages={1} />);
    // Nothing of A while B loads.
    expect(screen.queryByTitle("Prescription file")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe(ADMIN_COPY.viewer.loading);
    await act(async () => resolveB({ ok: true, data: { bytes: second, type: "application/pdf" } }));
    const frameB = (await screen.findByTitle("Prescription file")) as HTMLIFrameElement;
    expect(frameB).not.toBe(frameA);
    const postB = vi.fn();
    Object.defineProperty(frameB, "contentWindow", { value: { postMessage: postB } });
    fireEvent.load(frameB);
    expect(postB).toHaveBeenCalledTimes(1);
    expect(new Uint8Array(postB.mock.calls[0]![0].bytes)).toEqual(new Uint8Array([2]));
  });
});

describe("RxViewer (image)", () => {
  it("renders a blob image with zoom, and revokes the blob URL on unmount", async () => {
    fetchBytes.mockResolvedValue(ok("image/webp"));
    const { unmount } = render(<RxViewer rxId="a1" kind="image" pages={1} />);
    const img = (await screen.findByRole("img", { name: "Prescription file" })) as HTMLImageElement;
    expect(img.getAttribute("src")).toBe(created[0]);
    expect(created[0]).toMatch(/^blob:/);
    expect(screen.getByRole("button", { name: "Fit" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "200%" }));
    expect(screen.getByRole("button", { name: "200%" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.keyDown(screen.getByRole("group", { name: "Zoom" }), { key: "-" });
    expect(screen.getByRole("button", { name: "100%" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.keyDown(screen.getByRole("group", { name: "Zoom" }), { key: "+" });
    expect(screen.getByRole("button", { name: "200%" }).getAttribute("aria-pressed")).toBe("true");
    expect(revoked).toEqual([]);
    unmount();
    expect(revoked).toEqual([created[0]]);
  });

  it("the scrolling box is a named tab stop, so a keyboard can pan a zoomed file (D24 visual pass)", async () => {
    fetchBytes.mockResolvedValue(ok("image/webp"));
    render(<RxViewer rxId="a1" kind="image" pages={1} />);
    const img = await screen.findByRole("img", { name: "Prescription file" });
    const box = screen.getByRole("group", { name: "Prescription file, scrolls when zoomed" });
    expect(box).toContainElement(img);
    expect(box.tabIndex).toBe(0);
    fireEvent.keyDown(box, { key: "+" });
    expect(screen.getByRole("button", { name: "100%" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("leaves + and - alone outside the viewer, so typing in a note does not zoom", async () => {
    fetchBytes.mockResolvedValue(ok("image/webp"));
    render(
      <>
        <RxViewer rxId="a1" kind="image" pages={1} />
        <textarea aria-label="Reason" />
      </>,
    );
    await screen.findByRole("img", { name: "Prescription file" });
    fireEvent.keyDown(screen.getByLabelText("Reason"), { key: "+" });
    fireEvent.keyDown(window, { key: "+" });
    expect(screen.getByRole("button", { name: "Fit" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("revokes a blob made after unmount (a late response)", async () => {
    let resolve!: (v: unknown) => void;
    fetchBytes.mockReturnValue(new Promise((r) => (resolve = r)));
    const { unmount } = render(<RxViewer rxId="a1" kind="image" pages={1} />);
    unmount();
    await act(async () => resolve(ok("image/webp")));
    await waitFor(() => expect(created.length).toBe(revoked.length));
  });
});
