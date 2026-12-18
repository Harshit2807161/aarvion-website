import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import FlakySummaryReporter, { flakySummary } from "./playwright-flaky-summary.ts";

type Outcome = "expected" | "unexpected" | "flaky" | "skipped";

/** The parts of a Playwright TestCase and TestResult the reporter reads. */
function testCase(title: string, outcome: Outcome, file = "e2e/cart.spec.ts", line = 12) {
  return {
    title,
    titlePath: () => ["", "chromium", path.basename(file), title],
    location: { file: path.resolve(file), line, column: 1 },
    outcome: () => outcome,
  };
}
const result = (status: "passed" | "failed", message?: string) => ({
  status,
  errors: message ? [{ message }] : [],
});

afterEach(() => vi.unstubAllEnvs());

describe("flakySummary", () => {
  it("says so plainly when nothing was flaky", () => {
    expect(flakySummary([])).toBe("### E2E flaky tests\n\nNone: every test passed on its first try.\n");
  });

  it("lists each flaky test with its place and the first line of its first failure", () => {
    const md = flakySummary([
      {
        title: "chromium › cart.spec.ts › adds a pack",
        where: "e2e/cart.spec.ts:12",
        error: "Error: expect(locator).toBeVisible() failed",
      },
    ]);
    expect(md).toContain("1 test failed, then passed on its retry");
    expect(md).toContain("| chromium › cart.spec.ts › adds a pack | `e2e/cart.spec.ts:12` |");
    expect(md).toContain("expect(locator).toBeVisible() failed");
  });

  it("escapes pipes and keeps a long error to one short line", () => {
    const md = flakySummary([{ title: "a | b", where: "e2e/x.spec.ts:1", error: "x".repeat(500) }]);
    expect(md).toContain("a \\| b");
    expect(md.split("\n").find((l) => l.startsWith("| a"))!.length).toBeLessThan(300);
  });
});

describe("FlakySummaryReporter", () => {
  function run(events: [ReturnType<typeof testCase>, ReturnType<typeof result>][]) {
    const dir = mkdtempSync(path.join(tmpdir(), "flaky-"));
    const summary = path.join(dir, "summary.md");
    writeFileSync(summary, "");
    vi.stubEnv("GITHUB_STEP_SUMMARY", summary);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const reporter = new FlakySummaryReporter();
    for (const [t, r] of events) reporter.onTestEnd(t as never, r as never);
    reporter.onEnd();
    log.mockRestore();
    return readFileSync(summary, "utf8");
  }

  it("appends only the flaky tests to the job summary, once each, with the failed try's error", () => {
    const flaky = testCase("adds a pack", "flaky");
    const md = run([
      [testCase("loads home", "expected"), result("passed")],
      [flaky, result("failed", "\u001b[31mTimeout 5000ms exceeded\u001b[39m\nmore")],
      [flaky, result("passed")],
      [testCase("is broken", "unexpected"), result("failed", "real failure")],
    ]);
    expect(md).toContain("adds a pack");
    expect(md).toContain("Timeout 5000ms exceeded");
    expect(md).not.toContain("\u001b[");
    expect(md).not.toContain("loads home");
    expect(md).not.toContain("is broken");
    expect(md.match(/adds a pack/g)).toHaveLength(1);
  });

  it("writes the 'none' line when every test passed first time, and never throws without a summary file", () => {
    expect(run([[testCase("loads home", "expected"), result("passed")]])).toContain("None");
    vi.stubEnv("GITHUB_STEP_SUMMARY", "");
    const reporter = new FlakySummaryReporter();
    expect(() => reporter.onEnd()).not.toThrow();
  });

  it("is wired into the CI reporters next to github and html, and retries stay 1", () => {
    const config = readFileSync(path.join(import.meta.dirname, "../playwright.config.ts"), "utf8");
    expect(config).toContain('"./scripts/playwright-flaky-summary.ts"');
    expect(config).toContain("retries: process.env.CI ? 1 : 0");
  });
});
