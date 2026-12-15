"use client";

import { useEffect, useRef, useState } from "react";
import { adminFetchBytes } from "./admin-api";
import { ADMIN_COPY } from "./admin-copy";

/**
 * The staff view of one prescription file (Task D16). It fetches the file once through the
 * audited staff route (`rx.view` is written before the bytes are sent) and shows it:
 *
 * - an image as `<img src=blob:>` with zoom (fit, 100%, 200%; keys `+` and `-`);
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

type State =
  | { status: "loading" }
  | { status: "failed" }
  | { status: "image"; url: string }
  | { status: "pdf"; bytes: ArrayBuffer };

export function RxViewer({ rxId, kind }: { rxId: string; kind: "image" | "pdf"; pages: number }) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [zoom, setZoom] = useState<Zoom>("fit");
  const frame = useRef<HTMLIFrameElement>(null);
  const sent = useRef(false);

  useEffect(() => {
    let live = true;
    let url: string | null = null;
    void adminFetchBytes(`/api/admin/prescriptions/${encodeURIComponent(rxId)}/file`).then(
      (res) => {
        if (!live) return;
        if (!res.ok) return setState({ status: "failed" });
        if (kind === "pdf") return setState({ status: "pdf", bytes: res.data.bytes });
        url = URL.createObjectURL(new Blob([res.data.bytes], { type: res.data.type }));
        setState({ status: "image", url });
      },
    );
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [rxId, kind]);

  // Replies from the frame: only its own window counts (the frame's origin is opaque, so the
  // origin cannot be checked), and only the two shapes viewer.mjs sends.
  useEffect(() => {
    if (state.status !== "pdf") return;
    const onMessage = (e: MessageEvent) => {
      if (!frame.current?.contentWindow || e.source !== frame.current.contentWindow) return;
      if ((e.data as { type?: unknown } | null)?.type === "error") setState({ status: "failed" });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [state.status]);

  useEffect(() => {
    if (state.status !== "image") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "+" && e.key !== "-" && e.key !== "=") return;
      const step = e.key === "-" ? -1 : 1;
      setZoom((z) => ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, ZOOMS.indexOf(z) + step))]!);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state.status]);

  const V = ADMIN_COPY.viewer;
  if (state.status === "loading") return <p role="status">{V.loading}</p>;
  if (state.status === "failed") return <p role="alert">{V.failed}</p>;

  if (state.status === "pdf") {
    return (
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
    );
  }

  const labels: Record<Zoom, string> = { fit: V.fit, "100": V.zoom100, "200": V.zoom200 };
  return (
    <div>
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
      <div style={{ overflow: "auto", maxHeight: "75vh", marginTop: 8 }}>
        {/* eslint-disable-next-line @next/next/no-img-element -- a blob: URL of a private file */}
        <img
          src={state.url}
          alt={V.title}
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
