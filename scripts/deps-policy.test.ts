import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

type Deps = Record<string, string>;
const pkg = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, "../package.json"), "utf8"),
) as {
  dependencies?: Deps;
  devDependencies?: Deps;
  optionalDependencies?: Deps;
  peerDependencies?: Deps;
  pnpm?: { overrides?: Deps };
};

// An override can pull a banned package in just as a dependency can; overrides may be
// keyed "pkg@range", so only the name part counts.
const overrideNames = Object.keys(pkg.pnpm?.overrides ?? {}).map((k) =>
  k.replace(/^(@?[^@]+)@.*$/, "$1"),
);
const keys = [
  ...Object.keys({
    ...pkg.dependencies,
    ...pkg.devDependencies,
    ...pkg.optionalDependencies,
    ...pkg.peerDependencies,
  }),
  ...overrideNames,
];

const FORBIDDEN = [
  "framer-motion",
  "motion",
  "swiper",
  "embla-carousel",
  "embla-carousel-react",
  "gsap",
  "lenis",
  "locomotive-scroll",
  "sonner",
  "lucide-react",
  "tw-animate-css",
  "tailwindcss-animate",
];

const RADIX_ALLOWED = ["radix-ui", "@radix-ui/react-dialog", "@radix-ui/react-slot"];

describe("storefront dependency policy", () => {
  it.each(FORBIDDEN.map((name) => [name]))("never depends on %s", (name) => {
    expect(keys).not.toContain(name);
  });

  it("limits Radix to the dialog and slot primitives", () => {
    const radix = keys.filter((k) => k === "radix-ui" || k.startsWith("@radix-ui/"));
    expect(radix.filter((k) => !RADIX_ALLOWED.includes(k))).toEqual([]);
  });

  // The axe and Lighthouse gates run in CI against live pages, so a floating range could change what a PR
  // is held to. Pin them exactly, and only at a release at least 14 days old (add the date to
  // the PR that bumps one).
  it.each([["@axe-core/playwright"], ["@lhci/cli"]])("pins %s exactly", (name) => {
    expect(pkg.devDependencies?.[name]).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

// pdf.js renders staff-only prescription PDFs in a sandboxed frame (Task D16). It is the one
// parser we run on untrusted files in a browser, so: exact pin, and never bundled: the app code
// does not import it (scripts/copy-pdfjs.ts serves a copy from public/admin-viewer/pdfjs/).
describe("pdfjs-dist (the admin prescription viewer only)", () => {
  it("is pinned exactly, at or above the CVE-2024-4367 fix (4.2.67)", () => {
    const v = pkg.dependencies?.["pdfjs-dist"] ?? "";
    expect(v).toMatch(/^\d+\.\d+\.\d+$/);
    const [major, minor, patch] = v.split(".").map(Number) as [number, number, number];
    expect(major > 4 || (major === 4 && (minor > 2 || (minor === 2 && patch >= 67)))).toBe(true);
  });

  it("is not imported by any app source file", () => {
    const root = path.resolve(import.meta.dirname, "..");
    const importers = globSync("src/**/*.{ts,tsx}", { cwd: root }).filter(
      (f) => !f.endsWith(".test.ts") && !f.endsWith(".test.tsx") && /pdfjs-dist/.test(readFileSync(path.join(root, f), "utf8")),
    );
    expect(importers).toEqual([]);
  });
});
