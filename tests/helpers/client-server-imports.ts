import { globSync, readFileSync } from "node:fs";
import path from "node:path";

const src = path.resolve(import.meta.dirname, "../../src");

/**
 * Every `@/server/...` module that the client modules (files that start with `"use client"`)
 * matching `glob` (under `src/`) import at run time (a plain `import`, not `import type`), sorted.
 * Only the directive's files count: server components and server-only libs import the database
 * layer and its schemas freely. A client module's helper that has no directive is not scanned,
 * which is this check's limit. Client code reaches the server's schema
 * modules this way (rules, limits and copy shared with the routes), and a module that builds a Zod
 * object schema is what makes Zod probe for `eval`.
 */
export function serverModulesImportedBy(glob: string, skip: RegExp = /$^/): string[] {
  const found = new Set<string>();
  for (const f of globSync(glob, { cwd: src })) {
    if (/\.test\./.test(f) || skip.test(f)) continue;
    const text = readFileSync(path.join(src, f), "utf8");
    if (!/^\s*(["'])use client\1/.test(text)) continue;
    for (const m of text.matchAll(/^import (?!type )[^;]*?from "(@\/server\/[^"]+)";/gm)) {
      found.add(m[1]!);
    }
  }
  return [...found].sort();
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
