import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * `instrumentation-client.ts` turns off Zod's `new Function("")` probe so the browser has no CSP
 * violation to report. The control (the probe does fire without it) is `zod-probe-control.test.ts`,
 * in its own file: Zod is not re-evaluated by `vi.resetModules()` and caches the probe's answer, so
 * a control in this file would use up the one probe and make this test pass for nothing. Vitest
 * gives each test file its own worker, so this file starts with Zod's probe not yet run.
 */
const root = path.resolve(import.meta.dirname, "..");

/** Every `@/server/...` module a client component or lib imports at run time (not `import type`). */
function clientServerImports(): string[] {
  const files = globSync("{components,lib}/**/*.{ts,tsx}", { cwd: path.join(root, "src") }).filter(
    (f) => !/\.test\.|server-only|\/server\//.test(f),
  );
  const found = new Set<string>();
  for (const f of files) {
    const src = readFileSync(path.join(root, "src", f), "utf8");
    if (/^import "server-only"/m.test(src)) continue;
    for (const m of src.matchAll(/^import (?!type )[^;]*?from "(@\/server\/[^"]+)";/gm)) {
      found.add(m[1]!);
    }
  }
  return [...found].sort();
}

describe("instrumentation-client", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps every schema module a client bundle can import from calling the Function constructor", async () => {
    const calls: unknown[][] = [];
    vi.stubGlobal(
      "Function",
      new Proxy(globalThis.Function, {
        construct(target, args, newTarget) {
          calls.push(args);
          return Reflect.construct(target, args, newTarget);
        },
      }),
    );
    await import("./instrumentation-client");
    const specs = clientServerImports();
    // The modules the store's and the admin's client code import today include the schema ones.
    expect(specs).toEqual(expect.arrayContaining(["@/server/admin/rules"]));
    for (const spec of specs) await import(/* @vite-ignore */ spec);
    expect(calls).toEqual([]);
  });
});
