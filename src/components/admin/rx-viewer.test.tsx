import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RxViewer } from "./rx-viewer";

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
    const frame = (await screen.findByTitle("Prescription file")) as HTMLIFrameElement;
    const win = { postMessage: vi.fn() };
    Object.defineProperty(frame, "contentWindow", { value: win });
    const from = (source: unknown, data: unknown) =>
      act(() => {
        window.dispatchEvent(new MessageEvent("message", { data, source: source as Window }));
      });
    from({}, { type: "error" });
    expect(screen.queryByRole("alert")).toBeNull();
    from(window, { type: "error" });
    expect(screen.queryByRole("alert")).toBeNull();
    from(win, { type: "error" });
    expect(await screen.findByRole("alert")).toBeTruthy();
  });

  it("shows an error when the file cannot be fetched", async () => {
    fetchBytes.mockResolvedValue({ ok: false, status: 404, error: "not_found" });
    render(<RxViewer rxId="a1" kind="pdf" pages={1} />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByTitle("Prescription file")).toBeNull();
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
    fireEvent.keyDown(window, { key: "-" });
    expect(screen.getByRole("button", { name: "100%" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.keyDown(window, { key: "+" });
    expect(screen.getByRole("button", { name: "200%" }).getAttribute("aria-pressed")).toBe("true");
    expect(revoked).toEqual([]);
    unmount();
    expect(revoked).toEqual([created[0]]);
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
