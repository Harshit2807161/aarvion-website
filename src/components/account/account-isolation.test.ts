import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "../../..");

/**
 * The account shell is for the account pages. Nothing else may import it, so it never reaches a
 * first-load chunk (budgets) or couples another feature to it. The two lazy client bodies that
 * live outside the folder because they belong to their own feature (the prescriptions page, the
 * order list and the order page) may use the sign-in panel and the signed-out watch only.
 * Those bodies may in turn be imported only by their loader or their own page: a static
 * import anywhere else would put the watch in that page's first load, and the watch holds no text
 * that the first-load content check in e2e/budgets.spec.ts could find.
 */
const LAZY_BODIES = new Map([
  ["src/components/rx/rx-page.tsx", ["sign-in-panel", "use-signed-out-watch"]],
  ["src/components/orders/order-list.tsx", ["sign-in-panel", "use-signed-out-watch"]],
  ["src/components/orders/order-detail.tsx", ["use-signed-out-watch"]],
]);
const BODY_IMPORTERS = new Map([
  ["src/components/rx/rx-page", ["src/components/rx/rx-page-loader.tsx"]],
  ["src/components/orders/order-list", ["src/app/(store)/account/orders/page.tsx"]],
  ["src/components/orders/order-detail", ["src/app/(store)/order/[number]/page.tsx"]],
]);
const INSIDE = /^src\/(components\/account|app\/\(store\)\/account)\//;
const IS_TEST = /\.test\.tsx?$/;
// Every module specifier: `from "…"`, `import "…"`, `import("…")` and `require("…")` (the admin
// boundary test's pattern, src/components/admin/boundary.test.ts).
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/g;

/** `spec`, written in `file`, as a repo path without its extension; null for a package. */
function resolve(spec: string, file: string): string | null {
  const target = spec.startsWith("@/")
    ? `src/${spec.slice(2)}`
    : spec.startsWith(".")
      ? path.posix.join(path.posix.dirname(file), spec)
      : null;
  return target?.replace(/\.(tsx?|jsx?)$/, "") ?? null;
}

/** Every import of account code (or of a lazy body) in `source`, written in `file`, not allowed there. */
function findLeaks(file: string, source: string): string[] {
  if (INSIDE.test(file)) return [];
  const leaks: string[] = [];
  const allowed = LAZY_BODIES.get(file) ?? [];
  for (const m of source.matchAll(SPECIFIER)) {
    const target = resolve(m[1]!, file);
    if (!target) continue;
    const importers = BODY_IMPORTERS.get(target);
    const leak = importers
      ? !importers.includes(file)
      : INSIDE.test(target) && !allowed.includes(path.posix.basename(target));
    if (leak) leaks.push(`${file} -> ${m[1]}`);
  }
  return leaks;
}

describe("account isolation", () => {
  const files = globSync("src/**/*.{ts,tsx}", { cwd: root })
    .map((f) => f.split(path.sep).join("/"))
    .filter((f) => !IS_TEST.test(f));

  it("scans the source tree", () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it("is imported from nowhere outside the account folders", () => {
    const leaks = files.flatMap((file) =>
      findLeaks(file, readFileSync(path.join(root, file), "utf8")),
    );
    expect(leaks).toEqual([]);
  });

  // P12 review I2: the guard must see every form of import, and the two bodies that may use the
  // watch must not be pulled into another page's first load by a static import.
  it.each([
    ["src/components/shell/header.tsx", 'import "@/components/account/account-copy";'],
    ["src/components/shell/header.tsx", 'const c = require("@/components/account/account-copy");'],
    ["src/components/cart/cart-page.tsx", 'import { x } from "../account/account-routes";'],
    ["src/components/home/home.tsx", 'import { OrderList } from "@/components/orders/order-list";'],
    ["src/components/home/home.tsx", 'const P = lazy(() => import("@/components/rx/rx-page"));'],
    ["src/app/(store)/page.tsx", 'import { RxPage } from "../../components/rx/rx-page";'],
  ])("finds the leak in %s: %s", (file, source) => {
    expect(findLeaks(file, source)).toHaveLength(1);
  });

  it.each([
    [
      "src/app/(store)/account/orders/page.tsx",
      'import { OrderList } from "@/components/orders/order-list";',
    ],
    ["src/components/rx/rx-page-loader.tsx", 'const R = lazy(() => import("./rx-page"));'],
    [
      "src/components/rx/rx-page.tsx",
      'import { SignInPanel } from "@/components/account/sign-in-panel";',
    ],
    [
      "src/components/checkout/rx-step.tsx",
      'import { formatIstDay } from "@/components/rx/rx-page-copy";',
    ],
    ["src/server/privacy/export.ts", 'import { listAddresses } from "../account/addresses";'],
  ])("allows %s: %s", (file, source) => {
    expect(findLeaks(file, source)).toEqual([]);
  });
});
