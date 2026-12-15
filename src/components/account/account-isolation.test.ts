import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../../..");

/**
 * The account shell is for the account pages. Nothing else may import it, so it never reaches a
 * first-load chunk (budgets) or couples another feature to it. The two lazy client bodies that
 * live outside the folder because they belong to their own feature (the prescriptions page and
 * the order list) may use the sign-in panel and the signed-out watch only (the list, the watch).
 */
const LAZY_BODIES = new Map([
  ["src/components/rx/rx-page.tsx", ["sign-in-panel", "use-signed-out-watch"]],
  ["src/components/orders/order-list.tsx", ["use-signed-out-watch"]],
]);
const INSIDE = /^src\/(components\/account|app\/\(store\)\/account)\//;
const IS_TEST = /\.test\.tsx?$/;
// Static and dynamic imports, by alias, relative path or a ../account/ segment.
const IMPORT =
  /(?:from\s+|import\(\s*)["']([^"']*(?:components\/account\/|\.\.?\/account\/|\.\/account-)[^"']*)["']/g;

describe("account isolation", () => {
  const files = globSync("src/**/*.{ts,tsx}", { cwd: root })
    .map((f) => f.split(path.sep).join("/"))
    .filter((f) => !INSIDE.test(f) && !IS_TEST.test(f));

  it("scans the source tree", () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it("is imported from nowhere outside the account folders", () => {
    const leaks: string[] = [];
    for (const file of files) {
      const allowed = LAZY_BODIES.get(file) ?? [];
      for (const m of readFileSync(path.join(root, file), "utf8").matchAll(IMPORT)) {
        // `../account/` outside src/components is src/server/account, a different folder.
        if (m[1]!.includes("../account/") && !file.startsWith("src/components/")) continue;
        const target = m[1]!.split("/").pop()!;
        if (!allowed.includes(target)) leaks.push(`${file} -> ${m[1]}`);
      }
    }
    expect(leaks).toEqual([]);
  });
});
