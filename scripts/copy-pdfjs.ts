// Copies the pinned pdf.js build into public/admin-viewer/pdfjs/ (gitignored) so the staff
// prescription viewer serves it from our own origin: no vendored minified code in the repo.
// Run by `predev`, `prebuild` and `vercel-build` (Vercel does not run `prebuild`).
// Only the legacy minified build, the worker module and the standard fonts are copied: no
// cmaps (a PDF that needs a CJK cmap renders substituted glyphs) and no source maps. Of the wasm
// folder only the two plain-JS image decoders (JPEG 2000, and JBIG2 with CCITT fax) are copied: the
// frame's CSP has no 'wasm-unsafe-eval', and these are ES modules with no eval, so they run under
// `script-src 'self'` (viewer.mjs sets `useWasm: false`). No version file is written: the folder is
// public, and the pinned version is read back from the copied build by the test.
import { cpSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The CVE-2024-4367 (font-eval) fix. */
export const MIN_PDFJS_VERSION = "4.2.67";

const root = path.resolve(import.meta.dirname, "..");
const PACKAGE = path.join(root, "node_modules/pdfjs-dist");
export const VIEWER_PDFJS_DIR = path.join(root, "public/admin-viewer/pdfjs");

const parts = (v: string) => {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  if (!m) throw new Error(`copy-pdfjs: unreadable pdfjs-dist version "${v}"`);
  return [Number(m[1]), Number(m[2]), Number(m[3])] as const;
};

/** Throws when `version` is below MIN_PDFJS_VERSION. */
export function assertPdfjsVersion(version: string): void {
  const have = parts(version);
  const min = parts(MIN_PDFJS_VERSION);
  for (let i = 0; i < 3; i++) {
    if (have[i]! > min[i]!) return;
    if (have[i]! < min[i]!)
      throw new Error(`copy-pdfjs: pdfjs-dist ${version} is below ${MIN_PDFJS_VERSION}`);
  }
}

/** Replaces `outDir` with the pinned build (no version file: the folder is public). */
export function copyPdfjs(outDir: string = VIEWER_PDFJS_DIR): void {
  const { version } = JSON.parse(readFileSync(path.join(PACKAGE, "package.json"), "utf8")) as {
    version: string;
  };
  assertPdfjsVersion(version);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  for (const f of ["pdf.min.mjs", "pdf.worker.min.mjs"])
    cpSync(path.join(PACKAGE, "legacy/build", f), path.join(outDir, f));
  cpSync(path.join(PACKAGE, "standard_fonts"), path.join(outDir, "standard_fonts"), {
    recursive: true,
  });
  mkdirSync(path.join(outDir, "wasm"));
  for (const f of ["openjpeg_nowasm_fallback.js", "jbig2_nowasm_fallback.js"])
    cpSync(path.join(PACKAGE, "wasm", f), path.join(outDir, "wasm", f));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  copyPdfjs();
  console.log("copy-pdfjs: done");
}
