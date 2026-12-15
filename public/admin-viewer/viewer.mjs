// Runs inside the sandboxed frame (opaque origin, no cookies, no parent access). Task D16.
//
// The parent page fetches the prescription through the audited staff route and posts the bytes
// here once. pdf.js renders each page to a <canvas>: no text layer, no annotation layer, no
// link handling, no scripting, no network except our own /admin-viewer/ assets (fonts).
//
// The worker module is imported first so pdf.js finds `globalThis.pdfjsWorker` and runs its
// "fake worker" in this thread: an opaque-origin document cannot start a worker from our origin.
import "./pdfjs/pdf.worker.min.mjs";
import { AnnotationMode, getDocument, GlobalWorkerOptions } from "./pdfjs/pdf.min.mjs";

// Required to be non-empty by pdf.js; never fetched, because the worker is already loaded.
GlobalWorkerOptions.workerSrc = "./pdfjs/pdf.worker.min.mjs";

// pdf.js paces its drawing with requestAnimationFrame, which Chrome withholds from a cross-origin
// (here opaque-origin) frame that is scrolled out of view: a prescription below the fold would
// never finish drawing. Timers keep running, so pace with one instead.
window.requestAnimationFrame = (callback) => setTimeout(() => callback(performance.now()), 0);
window.cancelAnimationFrame = (id) => clearTimeout(id);

const MAX_PAGES = 20;
const MAX_CANVAS_SIDE = 4096;
const root = document.getElementById("pages");

const reply = (message) => window.parent.postMessage(message, "*"); // the parent checks event.source

async function render(bytes, scale) {
  const task = getDocument({
    data: new Uint8Array(bytes),
    // pdf.js 6 has no eval path (the option is gone); kept so an older pin still runs without it.
    isEvalSupported: false,
    enableXfa: false,
    disableFontFace: false,
    standardFontDataUrl: "./pdfjs/standard_fonts/",
    useSystemFonts: false,
    stopAtErrors: true,
  });
  const doc = await task.promise;
  const pages = Math.min(doc.numPages, MAX_PAGES);
  const ratio = window.devicePixelRatio || 1;
  for (let n = 1; n <= pages; n++) {
    const page = await doc.getPage(n);
    const base = page.getViewport({ scale });
    const k = Math.min(ratio, MAX_CANVAS_SIDE / Math.max(base.width, base.height));
    const viewport = page.getViewport({ scale: scale * k });
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    canvas.style.width = `${Math.floor(base.width)}px`; // CSSOM, not a style attribute: allowed
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", `Prescription page ${n} of ${pages}`);
    root.append(canvas);
    await page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE }).promise;
  }
  await task.destroy();
  return pages;
}

function onMessage(event) {
  if (event.source !== window.parent) return;
  const d = event.data;
  if (!d || d.type !== "render" || !(d.bytes instanceof ArrayBuffer)) return;
  if (typeof d.scale !== "number" || !(d.scale >= 0.25 && d.scale <= 4)) return;
  window.removeEventListener("message", onMessage); // exactly one render per frame
  render(d.bytes, d.scale).then(
    (pages) => reply({ type: "rendered", pages }),
    () => {
      root.replaceChildren(); // never leave a half-drawn prescription behind
      reply({ type: "error" });
    },
  );
}
window.addEventListener("message", onMessage);
