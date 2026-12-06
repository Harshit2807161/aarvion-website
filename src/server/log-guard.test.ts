import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Server code logs only through `log` (`src/server/log.ts`), which redacts by shape. This test
 * fails on a raw `console.*` call in any non-test `src/**` file except the logger itself and
 * browser modules (`"use client"`: the error boundaries log `name` and `digest` to the visitor's
 * own console). ESLint's `no-console` mirrors it for editor feedback, but an `eslint-disable`
 * comment silences a lint rule and not this test.
 *
 * RAW_CONSOLE_RATCHET: the files that still used `console` on main when the logger landed. It
 * may only shrink: H7 moves each file onto `log` and removes it here and from the matching
 * `aarvion/no-console-ratchet` block in `eslint.config.mjs` (ruling R8: the two lists are equal).
 */
export const RAW_CONSOLE_RATCHET: readonly string[] = [
  "src/app/api/account/addresses/route.ts",
  "src/app/api/auth/logout/route.ts",
  "src/app/api/cron/sweep/route.ts",
  "src/app/api/health/route.ts",
  "src/app/api/payments/webhook/route.ts",
  "src/app/api/prescriptions/route.ts",
  "src/app/dev/styleguide/page.tsx",
  "src/server/auth/login.ts",
  "src/server/files/sweep.ts",
  "src/server/http.ts",
  "src/server/notifications/send.ts",
  "src/server/orders/customer.ts",
  "src/server/orders/http.ts",
  "src/server/orders/payment.ts",
  "src/server/orders/reconcile.ts",
  "src/server/orders/refunds.ts",
  "src/server/payments/webhook-events.ts",
  "src/server/payments/webhook.ts",
  "src/server/prescriptions/upload.ts",
];

/** The size of the ratchet when it was built (19 files on main, preflight R9). Only goes down. */
const RATCHET_CEILING = 19;

const root = path.resolve(import.meta.dirname, "../..");
const RAW_CONSOLE = /\bconsole\s*\.\s*(log|info|warn|error|debug|trace)\b/;
const USE_CLIENT = /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*["']use client["']/;

function sourceFiles(): string[] {
  return globSync("src/**/*.{ts,tsx}", { cwd: root })
    .map((f) => f.split(path.sep).join("/"))
    .filter((f) => !/\.test\.tsx?$/.test(f) && !f.endsWith(".d.ts"))
    .sort();
}

const read = (f: string) => readFileSync(path.join(root, f), "utf8");

describe("raw console guard", () => {
  it("finds the source tree", () => {
    expect(sourceFiles()).toContain("src/server/log.ts");
  });

  it("no file outside the ratchet, the logger and client modules calls console", () => {
    const ratchet = new Set(RAW_CONSOLE_RATCHET);
    const offenders = sourceFiles().filter(
      (f) =>
        f !== "src/server/log.ts" &&
        !ratchet.has(f) &&
        RAW_CONSOLE.test(read(f)) &&
        !USE_CLIENT.test(read(f)),
    );
    expect(offenders, "log through `log` from src/server/log.ts instead of console").toEqual([]);
  });

  it.each(RAW_CONSOLE_RATCHET)("%s still calls console (else remove it from the ratchet)", (f) => {
    expect(
      RAW_CONSOLE.test(read(f)),
      `${f} no longer calls console: remove it from the ratchet`,
    ).toBe(true);
  });

  it("the ratchet only shrinks", () => {
    expect(RAW_CONSOLE_RATCHET.length).toBeLessThanOrEqual(RATCHET_CEILING);
    expect(new Set(RAW_CONSOLE_RATCHET).size).toBe(RAW_CONSOLE_RATCHET.length);
  });

  it("matches a call even with spacing", () => {
    expect(RAW_CONSOLE.test("console . error(x)")).toBe(true);
    expect(RAW_CONSOLE.test("myconsole.log(x)")).toBe(false);
    expect(USE_CLIENT.test('// note\n"use client";\nconsole.error(e)')).toBe(true);
    expect(USE_CLIENT.test('import x from "y";\n"use client";')).toBe(false);
  });
});

type Block = { name?: string; files?: string[]; rules?: Record<string, unknown> };
// A runtime import: eslint.config.mjs is plain JS with no types (allowJs is off).
const configUrl = pathToFileURL(path.join(root, "eslint.config.mjs")).href;
const blocks = ((await import(configUrl)) as { default: Block[] }).default;

describe("eslint no-console mirrors the guard (R8)", () => {
  const byName = (name: string) => blocks.find((b) => b.name === name);

  it("is an error for all of src", () => {
    expect(byName("aarvion/no-console")).toMatchObject({
      files: ["src/**/*.{ts,tsx}"],
      rules: { "no-console": "error" },
    });
  });

  it("is off only for the logger, tests and the two error boundaries", () => {
    expect(byName("aarvion/no-console-exempt")).toMatchObject({
      files: [
        "src/server/log.ts",
        "src/**/*.test.{ts,tsx}",
        "src/app/error.tsx",
        "src/app/global-error.tsx",
      ],
      rules: { "no-console": "off" },
    });
  });

  it("exempts exactly the ratchet paths", () => {
    const block = byName("aarvion/no-console-ratchet");
    expect(block?.rules).toEqual({ "no-console": "off" });
    expect([...(block?.files ?? [])].sort()).toEqual([...RAW_CONSOLE_RATCHET].sort());
  });

  it("names no other no-console override", () => {
    const others = blocks.filter(
      (b) => b.rules && "no-console" in b.rules && !b.name?.startsWith("aarvion/no-console"),
    );
    expect(others).toEqual([]);
  });
});
