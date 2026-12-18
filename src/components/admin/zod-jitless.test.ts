import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  recordingFunction,
  serverModulesImportedBy,
} from "../../../tests/helpers/client-server-imports";

/**
 * The admin pages run under a CSP without `'unsafe-eval'`, and Zod 4's `new Function("")` probe
 * (made when the first object schema is built, answer cached) would be reported by the browser as
 * a violation. `zod-jitless.ts` turns the probe off and `admin-gate.tsx` imports it first. The
 * control, that the probe does fire without it, is `src/zod-probe-control.test.ts`: Zod is not
 * re-evaluated by `vi.resetModules()`, so it has to be in another file (another worker) than this.
 */
describe("the admin client bundle and Zod's eval probe", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("admin-gate.tsx, the admin layout's client root, imports zod-jitless before anything else", () => {
    const gate = readFileSync(path.join(import.meta.dirname, "admin-gate.tsx"), "utf8");
    const imports = [...gate.matchAll(/^import [^;]*?["']([^"']+)["'];/gm)].map((m) => m[1]);
    expect(imports[0]).toBe("./zod-jitless");
  });

  it("builds no schema with a Function probe: every @/server module the admin code imports", async () => {
    const calls: unknown[][] = [];
    vi.stubGlobal("Function", recordingFunction(calls));
    await import("./zod-jitless");
    const specs = serverModulesImportedBy("components/admin/**/*.{ts,tsx}");
    expect(specs).toContain("@/server/admin/rules"); // the scan finds what it is there for
    for (const spec of specs) await import(/* @vite-ignore */ spec);
    expect(calls).toEqual([]);
  });
});
