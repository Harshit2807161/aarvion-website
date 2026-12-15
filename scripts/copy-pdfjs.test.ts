import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { assertPdfjsVersion, copyPdfjs, MIN_PDFJS_VERSION } from "./copy-pdfjs.ts";

const pinned = (
  JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../package.json"), "utf8")) as {
    dependencies: Record<string, string>;
  }
).dependencies["pdfjs-dist"];

const out = mkdtempSync(path.join(tmpdir(), "copy-pdfjs-"));
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe("copy-pdfjs", () => {
  it("pins pdfjs-dist exactly", () => {
    expect(pinned).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("copies the legacy build and the standard fonts, and the pinned version is the one copied", () => {
    copyPdfjs(out);
    // No version.json: it would advertise the parser version to anyone (the folder is public).
    expect(existsSync(path.join(out, "version.json"))).toBe(false);
    expect(readFileSync(path.join(out, "pdf.min.mjs"), "utf8")).toContain(`"${pinned}"`);
    expect(readFileSync(path.join(out, "pdf.worker.min.mjs"), "utf8")).toContain(`"${pinned}"`);
    for (const f of ["pdf.min.mjs", "pdf.worker.min.mjs"])
      expect(existsSync(path.join(out, f))).toBe(true);
    expect(existsSync(path.join(out, "standard_fonts"))).toBe(true);
  });

  it("copies the plain-JS image decoders and no .wasm file (the frame CSP has no wasm-unsafe-eval)", () => {
    copyPdfjs(out);
    expect(readdirSync(path.join(out, "wasm")).sort()).toEqual([
      "jbig2_nowasm_fallback.js",
      "openjpeg_nowasm_fallback.js",
    ]);
  });

  it("does not copy cmaps, the unminified build or source maps", () => {
    copyPdfjs(out);
    expect(existsSync(path.join(out, "cmaps"))).toBe(false);
    expect(existsSync(path.join(out, "pdf.mjs"))).toBe(false);
    expect(existsSync(path.join(out, "pdf.mjs.map"))).toBe(false);
  });

  it("refuses a version below the CVE-2024-4367 fix (4.2.67)", () => {
    expect(MIN_PDFJS_VERSION).toBe("4.2.67");
    expect(() => assertPdfjsVersion("4.2.66")).toThrow(/4\.2\.67/);
    expect(() => assertPdfjsVersion("3.11.174")).toThrow();
    expect(() => assertPdfjsVersion("4.2.67")).not.toThrow();
    expect(() => assertPdfjsVersion("5.0.1")).not.toThrow();
    expect(() => assertPdfjsVersion("garbage")).toThrow();
  });
});
