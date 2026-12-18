/**
 * A Playwright reporter for CI (H16 flake policy): CI keeps `retries: 1`, so a test that fails and
 * then passes on its retry leaves the job green and is easy to miss. This reporter appends every
 * such "flaky" test to the GitHub job summary (`GITHUB_STEP_SUMMARY`), with its place and the
 * first line of its first failure, and never fails the run. Read the summary on every PR; a flaky
 * test is triaged like a failure (docs/dev/testing.md).
 *
 * It reads only test titles, locations and error messages (e2e data is fake). Imports are
 * type-only, so it loads under Playwright's own TypeScript transform and under Vitest.
 */
import { appendFileSync } from "node:fs";
import path from "node:path";
import type { Reporter, TestCase, TestResult } from "@playwright/test/reporter";

export type FlakyEntry = { title: string; where: string; error: string };

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g;
const cell = (s: string) => s.replace(/\|/g, "\\|");
const oneLine = (s: string, max = 160) => {
  const first = s.replace(ANSI, "").trim().split("\n")[0] ?? "";
  return first.length > max ? `${first.slice(0, max - 1)}…` : first;
};

/** The job-summary Markdown for `flaky` (a "none" line when it is empty). */
export function flakySummary(flaky: readonly FlakyEntry[]): string {
  const head = "### E2E flaky tests\n\n";
  if (flaky.length === 0) return `${head}None: every test passed on its first try.\n`;
  const n = flaky.length;
  const rows = flaky.map(
    (f) => `| ${cell(f.title)} | \`${cell(f.where)}\` | ${cell(oneLine(f.error)) || "(no message)"} |`,
  );
  return [
    `${head}${n} test${n === 1 ? "" : "s"} failed, then passed on its retry. The job stays green (retries: 1); triage each one (docs/dev/testing.md).`,
    "",
    "| Test | Where | First failure |",
    "| --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
}

export default class FlakySummaryReporter implements Reporter {
  private readonly seen = new Map<TestCase, string>();

  onTestEnd(test: TestCase, result: TestResult): void {
    // Keep the first failed try's message; a later passing try does not replace it.
    if (result.status !== "passed" && result.status !== "skipped" && !this.seen.get(test)) {
      this.seen.set(test, result.errors[0]?.message ?? "");
    } else if (!this.seen.has(test)) {
      this.seen.set(test, "");
    }
  }

  onEnd(): void {
    const flaky: FlakyEntry[] = [];
    for (const [test, error] of this.seen) {
      if (test.outcome() !== "flaky") continue;
      flaky.push({
        title: test.titlePath().filter(Boolean).join(" › "),
        where: `${path.relative(process.cwd(), test.location.file)}:${test.location.line}`,
        error,
      });
    }
    console.log(`flaky tests: ${flaky.length}`);
    const file = process.env.GITHUB_STEP_SUMMARY;
    if (!file) return;
    try {
      appendFileSync(file, flakySummary(flaky));
    } catch {
      // A summary that cannot be written must never fail the run.
    }
  }

  printsToStdio(): boolean {
    return false;
  }
}
