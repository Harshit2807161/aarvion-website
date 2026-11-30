import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";
// Deployment tracing: Next emits pdf-worker.mjs as a plain asset whose own `import "pdf-lib"`
// resolves at run time, so nothing bundled would pull pdf-lib into the function. With pdf-lib in
// `serverExternalPackages` (next.config.ts), this import stays a runtime require that the file
// tracer follows, so pdf-lib and its dependencies ship beside the worker. It is never called here.
// Do not remove it: `pnpm check:rx-trace` (scripts/check-rx-trace.ts, run in CI) fails without it.
import "pdf-lib";

export type PdfScan =
  | { ok: true; pages: number }
  | {
      ok: false;
      error: "corrupt" | "too_many_pages" | "encrypted" | "active_content" | "busy";
    };

/** The most pages a prescription PDF may have (the worker enforces it; keep the two in step). */
export const PDF_MAX_PAGES = 20;
/**
 * A parse that takes longer than this is killed and the file refused (real files take ~90 ms).
 * The clock starts when the worker reports it is ready (pdf-lib imported), so a slow worker start
 * on a cold or loaded instance never counts against the file.
 */
export const PDF_SCAN_TIMEOUT_MS = 1000;
/**
 * How long a worker may take to start and import pdf-lib. Overrunning it, or a worker that fails
 * before it is ready, is `busy` (retryable, the upload keeps its slot), never a refusal of the file.
 */
export const PDF_WORKER_START_TIMEOUT_MS = 5000;
/** Scans waiting behind the running one; a further request is refused as `busy` (retryable). */
export const PDF_MAX_WAITING = 4;

const WORKER = fileURLToPath(new URL("./pdf-worker.mjs", import.meta.url));

// One scan per process at a time: pdf-lib inflates object streams off-heap, so a hostile file can
// take hundreds of MB before the timeout fires, and parallel scans would add up.
let running = false;
const waiting: (() => void)[] = [];
const release = () => {
  const next = waiting.shift();
  if (next) next();
  else running = false;
};

/** The worker's first message: it has imported pdf-lib and is about to parse. */
type Ready = { ready: true };
const BUSY: PdfScan = { ok: false, error: "busy" };
const CORRUPT: PdfScan = { ok: false, error: "corrupt" };

function runWorker(bytes: Uint8Array): Promise<PdfScan> {
  return new Promise((resolve) => {
    let worker: Worker;
    try {
      // The worker gets its own copy: a transferred buffer would detach the caller's bytes.
      worker = new Worker(WORKER, { workerData: new Uint8Array(bytes) });
    } catch {
      return resolve(BUSY); // could not start a thread (for example out of resources): retryable
    }
    let ready = false;
    let settled = false;
    let timer = setTimeout(() => finish(BUSY), PDF_WORKER_START_TIMEOUT_MS);
    function finish(r: PdfScan) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      resolve(r);
    }
    // Before ready, a failure is the server's (start-up), so busy; after it, the file's, so corrupt.
    const failed = () => finish(ready ? CORRUPT : BUSY);
    worker.on("message", (m: PdfScan | Ready) => {
      if ("ready" in m) {
        if (ready || settled) return;
        ready = true;
        clearTimeout(timer);
        timer = setTimeout(() => finish(CORRUPT), PDF_SCAN_TIMEOUT_MS);
      } else if (ready) finish(m);
      else failed(); // a result before ready is not a protocol this worker speaks
    });
    worker.once("error", failed);
    worker.once("exit", failed);
  });
}

/**
 * Validate a PDF by parsing it, not by pattern-matching its text. pdf-lib reads the file with
 * strict options in a worker thread (a hostile file cannot hold the server past
 * PDF_SCAN_TIMEOUT_MS of parsing), and the worker walks every definition of every indirect object,
 * object-stream members and duplicates included, refusing any dictionary key or action that can
 * run code, open a file or leak a path, and any reference to an object it never parsed.
 * Encryption, any parse error, a parse timeout, 0 pages and more than PDF_MAX_PAGES pages are
 * refused. A worker that cannot start, or is not ready within PDF_WORKER_START_TIMEOUT_MS, is
 * `busy`: the server is at fault, not the file, so the shopper may retry.
 * The bytes are only read, never rewritten: the caller stores the original, so a digital
 * signature stays valid. Fail closed: only a clean result from the worker is `ok`.
 *
 * RESIDUAL RISK (ruling in docs/decisions/rulings.md): pdf-lib reads the file linearly and a
 * viewer follows the cross-reference table, so a crafted file can still show a viewer something
 * this parse did not (for example a second trailer naming another `/Root`). The check is one layer.
 * The Phase D admin viewer MUST show prescriptions with pdf.js, scripting off, in a sandboxed
 * iframe (and never hand the file to a native PDF plugin). PDF metadata is kept (phase H).
 */
export async function scanPdf(bytes: Uint8Array): Promise<PdfScan> {
  // A cheap prefilter that can only refuse: a PDF ends with %%EOF within its last 1024 bytes.
  const tail = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).subarray(-1024);
  if (!tail.includes("%%EOF")) return { ok: false, error: "corrupt" };
  if (running) {
    if (waiting.length >= PDF_MAX_WAITING) return { ok: false, error: "busy" };
    await new Promise<void>((resolve) => waiting.push(resolve)); // the slot is handed over
  } else running = true;
  try {
    return await runWorker(bytes);
  } finally {
    release();
  }
}
