import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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

  it("copies the legacy build and the standard fonts, and writes the installed version", () => {
    copyPdfjs(out);
    expect(JSON.parse(readFileSync(path.join(out, "version.json"), "utf8"))).toEqual({
      version: pinned,
    });
    for (const f of ["pdf.min.mjs", "pdf.worker.min.mjs"])
      expect(existsSync(path.join(out, f))).toBe(true);
    expect(existsSync(path.join(out, "standard_fonts"))).toBe(true);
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
