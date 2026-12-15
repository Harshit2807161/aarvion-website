// Runs inside the sandboxed frame (opaque origin, no cookies, no parent access). Task D16.
//
// The parent page fetches the prescription through the audited staff route and posts the bytes
// here once. pdf.js renders each page to a <canvas>: no text layer, no annotation layer, no
// link handling, no scripting, no network except our own /admin-viewer/ assets (fonts, image
// decoders). Annotation appearances (a signature, a stamp, handwriting) are painted onto the canvas
// as pixels (`AnnotationMode.ENABLE`); that adds no DOM, link, form or action.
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
// Memory bounds for a hostile or just huge file. Chrome puts a sandboxed frame in its own process;
// Safari and Firefox may not, so a runaway render could take the admin tab with it.
const MAX_IMAGE_PIXELS = 25_000_000; // one embedded image (about the photo cap)
const MAX_PAGE_PIXELS = 12_000_000; // one page's canvas
const MAX_TOTAL_PIXELS = 100_000_000; // all canvases together (400 MB of backing store)
const MIN_PAGE_PIXELS = 250_000;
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
    maxImageSize: MAX_IMAGE_PIXELS,
    canvasMaxAreaInBytes: MAX_PAGE_PIXELS * 4,
    // JPEG 2000, JBIG2 and CCITT fax decode in plain JS: the CSP allows no wasm. The path is
    // absolute because the decoder is imported relative to the worker module, not this document.
    useWasm: false,
    wasmUrl: "/admin-viewer/pdfjs/wasm/",
  });
  const doc = await task.promise;
  const total = doc.numPages;
  const ratio = window.devicePixelRatio || 1;
  let pixels = 0;
  let drawn = 0;
  for (let n = 1; n <= Math.min(total, MAX_PAGES); n++) {
    const page = await doc.getPage(n);
    const base = page.getViewport({ scale });
    // Sharp on a dense screen, but never past the per-page, side and running-total budgets.
    const room = Math.min(MAX_PAGE_PIXELS, MAX_TOTAL_PIXELS - pixels);
    const k = Math.min(
      ratio,
      MAX_CANVAS_SIDE / Math.max(base.width, base.height),
      Math.sqrt(room / (base.width * base.height)),
    );
    if (room < MIN_PAGE_PIXELS || !(k > 0.05)) break; // out of budget: the parent says so
    const viewport = page.getViewport({ scale: scale * k });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    pixels += canvas.width * canvas.height;
    canvas.style.width = `${Math.floor(base.width)}px`; // CSSOM, not a style attribute: allowed
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", `Prescription page ${n} of ${total}`);
    root.append(canvas);
    await page.render({ canvas, viewport, annotationMode: AnnotationMode.ENABLE }).promise;
    drawn++;
  }
  await task.destroy();
  return { pages: drawn, total };
}

function onMessage(event) {
  if (event.source !== window.parent) return;
  const d = event.data;
  if (!d || d.type !== "render" || !(d.bytes instanceof ArrayBuffer)) return;
  if (typeof d.scale !== "number" || !(d.scale >= 0.25 && d.scale <= 4)) return;
  window.removeEventListener("message", onMessage); // exactly one render per frame
  render(d.bytes, d.scale).then(
    ({ pages, total }) => reply({ type: "rendered", pages, total }),
    () => {
      root.replaceChildren(); // never leave a half-drawn prescription behind
      reply({ type: "error" });
    },
  );
}
window.addEventListener("message", onMessage);
