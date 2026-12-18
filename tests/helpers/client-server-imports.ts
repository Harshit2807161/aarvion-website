import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";

const src = path.resolve(import.meta.dirname, "../../src");

/**
 * Every `@/server/...` module that the client modules (files that start with `"use client"`)
 * matching `glob` (under `root`, default `src/`) import at run time (a plain `import`, not
 * `import type`), sorted. It follows each client module into the local modules it imports
 * (relative, `@/components/...`, `@/lib/...`), which run in the browser too even without the
 * directive (H16: the scan used to stop at the directive's files), and collects their `@/server`
 * imports as well. Server components and server-only libs that no client module imports are not
 * reached: they import the database layer and its schemas freely. Client code reaches the server's
 * schema modules this way (rules, limits and copy shared with the routes), and a module that builds
 * a Zod object schema is what makes Zod probe for `eval`.
 */
export function serverModulesImportedBy(
  glob: string,
  skip: RegExp = /$^/,
  root: string = src,
): string[] {
  const found = new Set<string>();
  const seen = new Set<string>();
  const queue: string[] = [];
  for (const f of globSync(glob, { cwd: root })) {
    if (/\.test\./.test(f) || skip.test(f)) continue;
    if (/^\s*(["'])use client\1/.test(readFileSync(path.join(root, f), "utf8"))) queue.push(f);
  }
  while (queue.length > 0) {
    const f = queue.shift()!;
    if (seen.has(f)) continue;
    seen.add(f);
    const text = readFileSync(path.join(root, f), "utf8");
    for (const m of text.matchAll(/^import (?!type )[^;]*?from "([^"]+)";/gm)) {
      const spec = m[1]!;
      if (spec.startsWith("@/server/")) found.add(spec);
      else {
        const local = resolveLocal(root, f, spec);
        if (local && !skip.test(local) && !seen.has(local)) queue.push(local);
      }
    }
  }
  return [...found].sort();
}

/** `spec` imported from `from` as a file under `root`, or null when it is a package or missing. */
function resolveLocal(root: string, from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith(".")) base = path.join(path.dirname(from), spec);
  else if (spec.startsWith("@/components/") || spec.startsWith("@/lib/")) base = spec.slice(2);
  else return null;
  for (const ext of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
    const candidate = path.normalize(base + ext);
    if (/\.tsx?$/.test(candidate) && existsSync(path.join(root, candidate))) return candidate;
  }
  return null;
}

/** A `Function` constructor that records its calls; install with `vi.stubGlobal("Function", …)`. */
export function recordingFunction(calls: unknown[][]): FunctionConstructor {
  return new Proxy(globalThis.Function, {
    construct(target, args, newTarget) {
      calls.push(args);
      return Reflect.construct(target, args, newTarget);
    },
  });
}
