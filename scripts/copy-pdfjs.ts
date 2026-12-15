// Copies the pinned pdf.js build into public/admin-viewer/pdfjs/ (gitignored) so the staff
// prescription viewer serves it from our own origin: no vendored minified code in the repo.
// Run by `predev`, `prebuild` and `vercel-build` (Vercel does not run `prebuild`).
// Only the legacy minified build, the worker module and the standard fonts are copied: no
// cmaps (a PDF that needs a CJK cmap renders substituted glyphs), no source maps, no wasm.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

/** Replaces `outDir` with the pinned build and a `version.json`. */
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
  writeFileSync(path.join(outDir, "version.json"), `${JSON.stringify({ version })}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  copyPdfjs();
  console.log("copy-pdfjs: done");
}
