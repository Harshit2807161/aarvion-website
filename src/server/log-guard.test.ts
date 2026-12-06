import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Server code logs only through `log` (`src/server/log.ts`), which redacts by shape. This test
 * fails on any use of `console` (a call, `console["log"]`, `console.dir`, an alias such as
 * `const c = console`) in a non-test `src/**` file except the logger itself and browser modules
 * (`"use client"`: the error boundaries log `name` and `digest` to the visitor's own console).
 * Comments are ignored. ESLint's `no-console` mirrors it for editor feedback, but an
 * `eslint-disable` comment silences a lint rule and not this test.
 *
 * The raw-console ratchet that listed the files still on `console` when the logger landed is
 * empty and gone (H7): no exemption list remains, and none may be added.
 */

const root = path.resolve(import.meta.dirname, "../..");
/** Any reference to the global `console`, not just `console.log(`: indexing and aliasing too. */
const RAW_CONSOLE = /(?:(?<![\w$.])|\b(?:globalThis|global|window|self)\s*\.\s*)console(?![\w$])/;
const USE_CLIENT = /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*["']use client["']/;
/** Block comments, and line comments not preceded by `:` (so a URL in a string survives). */
const COMMENTS = /\/\*[\s\S]*?\*\/|(?<![:\\])\/\/[^\n]*/g;

const usesConsole = (source: string) => RAW_CONSOLE.test(source.replace(COMMENTS, ""));

function sourceFiles(): string[] {
  return globSync("src/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}", { cwd: root })
    .map((f) => f.split(path.sep).join("/"))
    .filter((f) => !/\.test\.[cm]?[jt]sx?$/.test(f) && !f.endsWith(".d.ts"))
    .sort();
}

const read = (f: string) => readFileSync(path.join(root, f), "utf8");

describe("raw console guard", () => {
  it("finds the source tree", () => {
    expect(sourceFiles()).toContain("src/server/log.ts");
  });

  it("no file outside the logger and client modules uses console", () => {
    const offenders = sourceFiles().filter(
      (f) => f !== "src/server/log.ts" && usesConsole(read(f)) && !USE_CLIENT.test(read(f)),
    );
    expect(offenders, "log through `log` from src/server/log.ts instead of console").toEqual([]);
  });

  it.each([
    ["a call", "console.error(x)", true],
    ["a call with spacing", "console . error(x)", true],
    ["an indexed call", 'console["log"](x)', true],
    ["console.dir", "console.dir(x)", true],
    ["an alias", "const c = console;\nc.log(x)", true],
    ["a destructured method", "const { log } = console;", true],
    ["globalThis.console", "globalThis.console.log(x)", true],
    ["another identifier", "myconsole.log(x); console_x(); obj.console", false],
    ["a line comment", "// logs to the console\nconst a = 1;", false],
    ["a block comment", "/* console.log(x) */ const a = 1;", false],
    ["code after a URL", 'const u = "https://x.test"; console.log(u);', true],
  ])("detects %s", (_label, source, expected) => {
    expect(usesConsole(source)).toBe(expected);
  });

  it("recognises a client module", () => {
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

  it("has no ratchet block left (H7 emptied it)", () => {
    expect(byName("aarvion/no-console-ratchet")).toBeUndefined();
  });

  it("names no other no-console override", () => {
    const others = blocks.filter(
      (b) => b.rules && "no-console" in b.rules && !b.name?.startsWith("aarvion/no-console"),
    );
    expect(others).toEqual([]);
  });
});
