"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { adminFetchBytes } from "./admin-api";
import { ADMIN_COPY } from "./admin-copy";

/**
 * The staff view of one prescription file (Task D16). It fetches the file once through the
 * audited staff route (`rx.view` is written before the bytes are sent) and shows it:
 *
 * - an image as `<img src=blob:>` with zoom (fit, 100%, 200%; keys `+` and `-` while focus is in the viewer);
 * - a PDF in `<iframe sandbox="allow-scripts">` at `/admin-viewer/pdf.html`, which has an
 *   opaque origin (never `allow-same-origin`): no cookies, no reach into this page. The bytes are
 *   transferred to the frame with `postMessage`; messages are accepted only from that frame's
 *   own window. pdf.js renders canvases there (`public/admin-viewer/viewer.mjs`).
 *
 * There is no download or open-in-tab control, and the file is never navigated to directly.
 */
const ZOOMS = ["fit", "100", "200"] as const;
type Zoom = (typeof ZOOMS)[number];
const PDF_SCALE = 1.5;
/**
 * What the viewer tells its parent: `ready` once the file has been drawn (every page of a PDF, or
 * the first pages of a long one; an image once the browser has decoded it), `failed` when it
 * could not be shown (a bad fetch, a frame that failed or timed out, an image that will not
 * decode), `loading` before either.
 */
export type ViewerStatus = "loading" | "ready" | "failed";
/** How long the frame gets to draw after it has the bytes; then it is removed (a hung render). */
export const RENDER_TIMEOUT_MS = 30_000;

type Failure = "failed" | "notFound" | "rateLimited" | "unshown";
type State =
  | { status: "loading" }
  | { status: "failed"; why: Failure }
  | { status: "image"; url: string }
  | { status: "pdf"; bytes: ArrayBuffer };

const whyOf = (status: number): Failure =>
  status === 404 ? "notFound" : status === 429 ? "rateLimited" : "failed";

/**
 * Keyed by file, so a new `rxId` (or kind) starts from nothing: the previous patient's frame, bytes
 * and "already sent" flag are gone with the old instance, never shown beside the new file.
 */
export function RxViewer(props: {
  rxId: string;
  kind: "image" | "pdf";
  pages: number;
  /** Told on every change of the viewer's status (see `ViewerStatus`). */
  onStatus?: (status: ViewerStatus) => void;
}) {
  return <Viewer key={`${props.kind}:${props.rxId}`} {...props} />;
}

function Viewer({
  rxId,
  kind,
  pages,
  onStatus,
}: {
  rxId: string;
  kind: "image" | "pdf";
  pages: number;
  onStatus?: (status: ViewerStatus) => void;
}) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [zoom, setZoom] = useState<Zoom>("fit");
  const [decoded, setDecoded] = useState(false); // the <img> has loaded
  const [drawn, setDrawn] = useState<{ pages: number; total: number } | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const sent = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };

  useEffect(() => {
    let live = true;
    let url: string | null = null;
    void adminFetchBytes(`/api/admin/prescriptions/${encodeURIComponent(rxId)}/file`).then(
      (res) => {
        if (!live) return;
        if (!res.ok) return setState({ status: "failed", why: whyOf(res.status) });
        if (kind === "pdf") return setState({ status: "pdf", bytes: res.data.bytes });
        url = URL.createObjectURL(new Blob([res.data.bytes], { type: res.data.type }));
        setState({ status: "image", url });
      },
    );
    return () => {
      live = false;
      stopTimer();
      if (url) URL.revokeObjectURL(url);
    };
  }, [rxId, kind]);

  // Replies from the frame: only its own window, whose origin is always "null" (opaque), and only
  // the two shapes viewer.mjs sends.
  useEffect(() => {
    if (state.status !== "pdf") return;
    const onMessage = (e: MessageEvent) => {
      if (!frame.current?.contentWindow || e.source !== frame.current.contentWindow) return;
      if (e.origin !== "null") return;
      const d = e.data as { type?: unknown; pages?: unknown; total?: unknown } | null;
      if (d?.type === "error") {
        stopTimer();
        setState({ status: "failed", why: "unshown" });
      } else if (d?.type === "rendered" && Number.isInteger(d.pages) && Number.isInteger(d.total)) {
        stopTimer();
        // The frame draws nothing at all (page 1 too large, or an empty PDF) and still says
        // "rendered" with 0 pages: that is a file that could not be shown, never a finished one.
        if ((d.pages as number) < 1) setState({ status: "failed", why: "unshown" });
        else setDrawn({ pages: d.pages as number, total: d.total as number });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [state.status]);

  // The give-up clock starts when the frame is mounted, not when it loads: a frame whose page or
  // script never arrives must still end in the error state, not in "Drawing the pages…" for ever.
  useEffect(() => {
    if (state.status !== "pdf") return;
    timer.current = setTimeout(
      () => setState({ status: "failed", why: "unshown" }),
      RENDER_TIMEOUT_MS,
    );
    return stopTimer;
  }, [state.status]);

  const status: ViewerStatus =
    state.status === "failed"
      ? "failed"
      : (state.status === "image" && decoded) || (state.status === "pdf" && drawn)
        ? "ready"
        : "loading";
  useEffect(() => {
    onStatus?.(status);
    // Gone (another file, or the page left its viewer): nothing is drawn, so nothing is "ready".
    return () => onStatus?.("loading");
  }, [status, onStatus]);

  const V = ADMIN_COPY.viewer;
  if (state.status === "loading") return <p role="status">{V.loading}</p>;
  if (state.status === "failed") return <p role="alert">{V[state.why]}</p>;

  if (state.status === "pdf") {
    const expected = drawn ? Math.max(drawn.total, pages) : 0;
    return (
      <div>
        {!drawn && <p role="status">{V.rendering}</p>}
        {drawn && drawn.pages < expected && <p>{V.truncated(drawn.pages, expected)}</p>}
        <iframe
          ref={frame}
          title={V.title}
          sandbox="allow-scripts"
          src="/admin-viewer/pdf.html"
          referrerPolicy="no-referrer"
          style={{ width: "100%", height: "75vh", border: 0 }}
          onLoad={() => {
            // Once: the bytes are transferred, so a second load (a frame reload) has none to send.
            if (sent.current || !frame.current?.contentWindow) return;
            sent.current = true;
            const bytes = state.bytes;
            frame.current.contentWindow.postMessage(
              { type: "render", bytes, scale: PDF_SCALE },
              "*",
              [bytes],
            );
          }}
        />
      </div>
    );
  }

  // +, = and - zoom while focus is inside the viewer only, never in a field elsewhere on the page.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "+" && e.key !== "-" && e.key !== "=") return;
    if ((e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
    const step = e.key === "-" ? -1 : 1;
    setZoom((z) => ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, ZOOMS.indexOf(z) + step))]!);
  };
  const labels: Record<Zoom, string> = { fit: V.fit, "100": V.zoom100, "200": V.zoom200 };
  return (
    <div onKeyDown={onKeyDown}>
      <div role="group" aria-label={V.zoomLabel} style={{ display: "flex", gap: 8 }}>
        {ZOOMS.map((z) => (
          <button
            key={z}
            type="button"
            className="btn"
            aria-pressed={zoom === z}
            onClick={() => setZoom(z)}
          >
            {labels[z]}
          </button>
        ))}
      </div>
      {/* Chrome makes a scrolling box a tab stop anyway: name it, so a screen reader announces
          more than an empty group, and a keyboard can pan a zoomed file from it. */}
      <div
        role="group"
        aria-label={V.scrollLabel}
        tabIndex={0}
        style={{ overflow: "auto", maxHeight: "75vh", marginTop: 8 }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- a blob: URL of a private file */}
        <img
          src={state.url}
          alt={V.title}
          onLoad={() => setDecoded(true)}
          onError={() => setState({ status: "failed", why: "unshown" })}
          style={
            zoom === "fit"
              ? { maxWidth: "100%", height: "auto" }
              : { width: `${zoom}%`, maxWidth: "none" }
          }
        />
      </div>
    </div>
  );
}
