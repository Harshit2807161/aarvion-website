import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../../..");

/**
 * The account shell is for the account pages. Nothing else may import it, so it never reaches a
 * first-load chunk (budgets) or couples another feature to it. The one lazy client body that
 * lives outside the folder because it belongs to its own feature (the prescriptions page) may use
 * the sign-in panel and the signed-out watch only.
 */
const LAZY_BODIES = new Map([
  ["src/components/rx/rx-page.tsx", ["sign-in-panel", "use-signed-out-watch"]],
]);
const INSIDE = /^src\/(components\/account|app\/\(store\)\/account)\//;
const IS_TEST = /\.test\.tsx?$/;
const IMPORT = /from\s+["']((?:@\/components\/account\/|\.\/account-)[^"']*)["']/g;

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
        const target = m[1]!.split("/").pop()!;
        if (!allowed.includes(target)) leaks.push(`${file} -> ${m[1]}`);
      }
    }
    expect(leaks).toEqual([]);
  });
});
