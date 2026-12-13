import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Ruling (phase D): nothing outside `src/app/(admin)` imports `src/components/admin/**`, so admin
 * code never enters a storefront page's first-load JS and the bundle ratchets do not move. This
 * scans every source file under src/ (the store and checkout groups, the root layout, the other
 * components and the rest), not just the ones the ruling names.
 */
const root = path.resolve(import.meta.dirname, "../../..");
const norm = (f: string) => f.split(path.sep).join("/");

const isAdminOwned = (f: string) =>
  f.startsWith("src/components/admin/") || f.startsWith("src/app/(admin)/");

const files = globSync("src/**/*.{ts,tsx}", { cwd: root })
  .map(norm)
  .filter((f) => !isAdminOwned(f));

/** Module specifiers: `from "x"`, `import "x"`, `import("x")`, `require("x")`. */
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/g;

/** Whether `spec`, written in `file`, names admin-owned code. */
export function reachesAdmin(spec: string, file: string): boolean {
  const resolved = spec.startsWith(".")
    ? norm(path.posix.join(path.posix.dirname(file), spec))
    : spec.replace(/^@\//, "src/");
  return (
    /^src\/components\/admin(\/|$)/.test(resolved) || /^src\/app\/\(admin\)(\/|$)/.test(resolved)
  );
}

describe("admin boundary", () => {
  it("scans the store, checkout, root layout and shared components", () => {
    expect(files).toContain("src/app/layout.tsx");
    expect(files.some((f) => f.startsWith("src/app/(store)/"))).toBe(true);
    expect(files.some((f) => f.startsWith("src/app/(checkout)/"))).toBe(true);
    expect(files.some((f) => f.startsWith("src/components/base/"))).toBe(true);
    expect(files.some(isAdminOwned)).toBe(false);
  });

  it("recognises every way of naming admin code", () => {
    const at = "src/components/cart/x.tsx";
    expect(reachesAdmin("@/components/admin/admin-shell", at)).toBe(true);
    expect(reachesAdmin("@/components/admin", at)).toBe(true);
    expect(reachesAdmin("../admin/admin-gate", at)).toBe(true);
    expect(reachesAdmin("@/app/(admin)/layout", at)).toBe(true);
    expect(reachesAdmin("@/components/administration", at)).toBe(false);
    expect(reachesAdmin("@/server/admin/permissions", at)).toBe(false);
  });

  it.each(files.map((f) => [f]))("%s imports no admin code", (file) => {
    const source = readFileSync(path.join(root, file), "utf8");
    const hits = [...source.matchAll(SPECIFIER)]
      .map((m) => m[1]!)
      .filter((spec) => reachesAdmin(spec, file));
    expect(hits).toEqual([]);
  });
});
