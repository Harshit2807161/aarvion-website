import { readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { headerValues } from "../../tests/helpers/next-header-match";
import { buildCsp, classify, INLINE_MODE, securityHeaderRules } from "./security-headers";

// Review Focus 2: every page and route handler that exists maps to a class, and anything no
// class names falls to the strict default (store CSP for pages, API policy under /api).
const APP = join(process.cwd(), "src", "app");
const ENV = { dev: false, onVercel: true };
const RX_FILES = ["/api/prescriptions/x1/file", "/api/admin/prescriptions/x1/file"];

function appPaths(): { file: string; path: string }[] {
  const entries = readdirSync(APP, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && (e.name === "page.tsx" || e.name === "route.ts"))
    .map((e) => {
      const file = relative(APP, join(e.parentPath, e.name));
      const segments = file
        .split(sep)
        .slice(0, -1)
        .filter((s) => !/^\(.*\)$/.test(s)) // route groups
        .map((s) => s.replace(/^\[+\.{0,3}([^\]]+)\]+$/, (_, name: string) => `${name}1`)); // [x] → x1
      return { file, path: `/${segments.join("/")}` };
    });
}

function expectedClass(path: string) {
  if (/^\/api\/(admin\/)?prescriptions\/[^/]+\/file$/.test(path)) return "rxFile";
  if (path === "/api" || path.startsWith("/api/")) return "api";
  // Never a document: the product photo media route answers images (security-headers.ts `api`).
  if (path === "/media" || path.startsWith("/media/")) return "api";
  if (path.startsWith("/admin-viewer/")) return "adminViewer";
  if (path === "/admin" || path.startsWith("/admin/")) return "admin";
  return "store";
}

describe("classify", () => {
  const paths = appPaths();

  it("finds the app's pages and routes", () => {
    expect(paths.length).toBeGreaterThan(40);
    expect(paths.map((p) => p.path)).toContain("/api/prescriptions/id1/file");
    expect(paths.map((p) => p.path)).toContain("/");
  });

  it.each(paths)("$file → $path", ({ path }) => {
    const cls = classify(path);
    expect(cls).toBe(expectedClass(path));
    // …and next.config's rules serve that class's CSP there: none for rxFile (the route's own)
    // and none for admin (src/proxy.ts sends the only one, with a nonce; H16 I2).
    const csp = headerValues(securityHeaderRules(ENV), path).get("content-security-policy");
    expect(csp).toEqual(
      cls === "rxFile" || cls === "admin"
        ? undefined
        : [buildCsp(cls, { ...ENV, inlineMode: INLINE_MODE })],
    );
  });

  it("gives rxFile to exactly the two file routes", () => {
    for (const p of RX_FILES) expect(classify(p)).toBe("rxFile");
    expect(classify("/api/prescriptions/x1/file/more")).toBe("api");
    expect(classify("/api/prescriptions/x1")).toBe("api");
    expect(classify("/api/prescriptions/staging/x1")).toBe("api");
  });

  it("defaults to the strict policies for routes no class names", () => {
    expect(classify("/order/AAR-2611-00042")).toBe("store");
    expect(classify("/no-such-page")).toBe("store");
    expect(classify("/dev/pay/x1")).toBe("store");
    expect(classify("/media/products/a/0123abcd.webp")).toBe("api");
    expect(classify("/api/a-route-added-later")).toBe("api");
    expect(classify("/admin/a-page-added-later")).toBe("admin");
    expect(classify("/administrator")).toBe("store");
    expect(classify("/admin-viewer/pdf.html")).toBe("adminViewer");
  });
});
