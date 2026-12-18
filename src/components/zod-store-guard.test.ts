import { afterEach, expect, it, vi } from "vitest";
import {
  recordingFunction,
  serverModulesImportedBy,
} from "../../tests/helpers/client-server-imports";

/**
 * The store's client code must not build a Zod object schema: the store has no switch to turn
 * Zod's `new Function("")` probe off (it would add about 5 kB to every page's first load), and
 * its CSP has no `'unsafe-eval'`, so the browser would report a `securitypolicyviolation` on every
 * page that built one. This imports every `@/server` module the store's components and libs import
 * at run time, with nothing configured, and sees no probe. If it fails, a client module started to
 * import a schema module (`z.object`): move what it needs (a constant, a type) into a module with
 * no schema, as `catalogue/pricing` and `orders/rules` are, or set `jitless` for the store and
 * pay the bytes. It is its own file, so its own worker, with Zod's cached probe not yet used.
 */
afterEach(() => vi.unstubAllGlobals());

it("no @/server module the store's client code imports builds a Zod object schema", async () => {
  const calls: unknown[][] = [];
  vi.stubGlobal("Function", recordingFunction(calls));
  const specs = serverModulesImportedBy("{components,lib}/**/*.{ts,tsx}", /^components\/admin\//);
  expect(specs).toContain("@/server/catalogue/pricing");
  for (const spec of specs) await import(/* @vite-ignore */ spec);
  expect(calls).toEqual([]);
});
