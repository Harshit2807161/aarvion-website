import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The admin pages run under a CSP without `'unsafe-eval'`. Zod 4 probes for `eval` with a
 * `new Function("")` the first time an object schema is built; the throw is caught, but the browser
 * still fires a `securitypolicyviolation` for it (seen by `e2e/admin.spec.ts`), which would be noise
 * for any report endpoint. `zod-jitless.ts` turns the probe off, so it has to run before the first
 * schema is built: before `@/server/admin/rules`, which the admin forms import for their rules.
 */
const dir = path.resolve(import.meta.dirname);

describe("admin forms and the Zod eval probe", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("building the admin rules calls no Function constructor once zod-jitless has run", async () => {
    vi.resetModules();
    const calls: unknown[][] = [];
    const Real = globalThis.Function;
    vi.stubGlobal(
      "Function",
      new Proxy(Real, {
        construct(target, args, newTarget) {
          calls.push(args);
          return Reflect.construct(target, args, newTarget);
        },
      }),
    );
    await import("./zod-jitless");
    await import("@/server/admin/rules");
    expect(calls).toEqual([]);
  });

  it("every admin component that imports the rules at run time imports zod-jitless first", () => {
    const withRules = globSync("*.{ts,tsx}", { cwd: dir })
      .filter((f) => !/\.test\./.test(f))
      .map((f) => ({ f, src: readFileSync(path.join(dir, f), "utf8") }))
      .filter(({ src }) => /^import (?!type )[^;]*from "@\/server\/admin\/rules";/m.test(src));
    expect(withRules.length).toBeGreaterThan(0);
    for (const { f, src } of withRules) {
      const imports = [...src.matchAll(/^import [^;]*?["']([^"']+)["'];/gm)].map((m) => m[1]);
      expect(imports.indexOf("./zod-jitless"), f).toBeGreaterThanOrEqual(0);
      expect(imports.indexOf("./zod-jitless"), f).toBeLessThan(
        imports.indexOf("@/server/admin/rules"),
      );
    }
  });
});
