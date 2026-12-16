import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cx } from "./cx.ts";

describe("cx", () => {
  it("drops falsy values and joins the rest", () => {
    expect(cx("a", false, null, undefined, "b", 0 && "c")).toBe("a b");
  });

  it("takes arrays and objects like clsx", () => {
    expect(cx(["a", { b: true, c: false }], "d")).toBe("a b d");
  });

  it("does not merge Tailwind utilities (that is what `cn` is for)", () => {
    expect(cx("px-2", "px-4")).toBe("px-2 px-4");
  });
});

/** Every non-test source file under src/. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}

const IMPORTS_CN =
  /(?:from|import|require)\s*\(?\s*["'](?:@\/lib\/cn|\.{1,2}\/(?:[^"']*\/)?cn|tailwind-merge)(?:\.tsx?|\/[^"']*)?["']/;

describe("tailwind-merge stays off the first-load path", () => {
  // Every other import of `@/lib/cn` pulls tailwind-merge (about 8.7 kB gzipped) into the shared
  // chunk of every store page. The one allowed caller is lazy (the OTP field's slot component).
  const ALLOWED = ["src/lib/cn.ts", "src/components/ui/input-otp.tsx"];

  it("the pattern catches every way of reaching cn or tailwind-merge", () => {
    for (const line of [
      'import { cn } from "@/lib/cn";',
      'import { cn } from "@/lib/cn.ts";',
      'import { cn } from "../../lib/cn";',
      'const m = await import("@/lib/cn");',
      'import { twMerge } from "tailwind-merge";',
      'import { twMerge } from "tailwind-merge/dist/bundle-mjs.mjs";',
      'import "tailwind-merge";',
    ]) {
      expect(IMPORTS_CN.test(line), line).toBe(true);
    }
    expect(IMPORTS_CN.test('import { cx } from "@/lib/cx";')).toBe(false);
  });

  it("only the allowed modules import cn or tailwind-merge", () => {
    const offenders = sources("src").filter((f) => {
      if (ALLOWED.includes(f)) return false;
      const text = readFileSync(f, "utf8");
      // `from "…"`, a bare `import "…"`, `import("…")` and `require("…")`, with or without `.ts`.
      return IMPORTS_CN.test(text);
    });
    expect(offenders).toEqual([]);
  });
});
