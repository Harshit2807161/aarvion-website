import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const rc = JSON.parse(readFileSync(path.join(root, "lighthouserc.json"), "utf8")) as {
  ci: {
    collect?: { url?: string[]; numberOfRuns?: number; settings?: Record<string, unknown> };
    assert?: { preset?: string; assertions?: Record<string, unknown> };
    upload?: unknown;
  };
};
const workflow = readFileSync(path.join(root, ".github/workflows/lighthouse.yml"), "utf8");
// The workflow without comment lines, so a comment can explain a word the checks forbid.
const code = workflow
  .split("\n")
  .filter((line) => !line.trim().startsWith("#"))
  .join("\n");

const median = { aggregationMethod: "median" };
const SECRET = "VERCEL_AUTOMATION_BYPASS_SECRET";

describe("lighthouserc.json (the section 9 mobile budgets)", () => {
  it("asserts exactly the budgets, as the median of the runs", () => {
    expect(rc.ci.assert?.assertions).toEqual({
      "categories:performance": ["error", { minScore: 0.9, ...median }],
      "categories:accessibility": ["error", { minScore: 0.95, ...median }],
      "categories:best-practices": ["error", { minScore: 0.9, ...median }],
      "categories:seo": ["error", { minScore: 0.9, ...median }],
      "largest-contentful-paint": ["error", { maxNumericValue: 2500, ...median }],
      "cumulative-layout-shift": ["error", { maxNumericValue: 0.1, ...median }],
      "total-blocking-time": ["error", { maxNumericValue: 200, ...median }],
    });
  });

  it("uses no preset, so only these assertions apply", () => {
    expect(rc.ci.assert?.preset).toBeUndefined();
  });

  it("runs the mobile preset three times", () => {
    // Lighthouse's default is mobile; `preset: "desktop"` would switch it.
    expect(rc.ci.collect?.settings?.preset).toBeUndefined();
    expect(rc.ci.collect?.settings?.formFactor).toBeUndefined();
    expect(rc.ci.collect?.numberOfRuns).toBe(3);
  });

  it("lists the six paths", () => {
    expect(rc.ci.collect?.url).toEqual([
      "/",
      "/category/cardiology",
      "/product/sacuwin-100",
      "/login",
      "/cart",
      "/legal/privacy",
    ]);
  });

  it("has no upload target", () => {
    expect(rc.ci).not.toHaveProperty("upload");
    expect(JSON.stringify(rc)).not.toContain("temporary-public-storage");
  });

  it("never carries the bypass header (the workflow adds it)", () => {
    expect(JSON.stringify(rc).toLowerCase()).not.toContain("x-vercel-protection-bypass");
  });
});

describe(".github/workflows/lighthouse.yml", () => {
  it("runs only for a successful Preview deployment, as one job named lighthouse", () => {
    expect(code).toMatch(/^on:\s*\n\s+deployment_status:/m);
    expect(code).not.toContain("pull_request");
    expect(code).toMatch(/^ {2}lighthouse:/m);
    expect(code).toContain("github.event.deployment_status.state == 'success'");
    expect(code).toContain("startsWith(github.event.deployment_status.environment, 'Preview')");
    expect(code).toContain("timeout-minutes: 15");
  });

  it("holds contents: read and nothing else (R18)", () => {
    expect(code).toMatch(/^permissions:\s*\n\s+contents: read\s*\n/m);
    expect(code).not.toContain("write");
  });

  it("checks out the default branch, never the deployment, and keeps no credentials (R18)", () => {
    expect(code).toContain("ref: ${{ github.event.repository.default_branch }}");
    expect(code).toContain("persist-credentials: false");
    expect(code).not.toMatch(/deployment\.sha|deployment\.ref|github\.sha|github\.head_ref/);
  });

  it("uploads nothing", () => {
    expect(code).not.toContain("upload-artifact");
    expect(code).not.toContain("temporary-public-storage");
    expect(code).not.toMatch(/lhci upload|lhci autorun/);
  });

  it("runs collect and assert with the pinned lhci", () => {
    expect(code).toContain("pnpm exec lhci collect");
    expect(code).toContain("pnpm exec lhci assert");
    expect(code).toContain("--numberOfRuns=3");
  });

  it("uses the bypass secret once, in the extraHeaders of the collect step only", () => {
    const uses = code.split("\n").filter((l) => l.includes(`secrets.${SECRET}`));
    expect(uses).toHaveLength(1);
    expect(uses[0]).toContain("x-vercel-protection-bypass");
    expect(code).not.toMatch(/\$\{\{\s*secrets\.(?!VERCEL_AUTOMATION_BYPASS_SECRET)/);
    expect(code).toContain('--settings.extraHeaders="$EXTRA_HEADERS"');
    const step = (needle: string) => code.split(/\n {6}- /).find((s) => s.includes(needle)) ?? "";
    expect(step("lhci collect")).toContain(SECRET);
    for (const other of ["actions/checkout", "pnpm install", "lhci assert"]) {
      expect(step(other)).not.toContain(SECRET);
    }
  });

  it("fails with the gate message when the secret is empty", () => {
    expect(code).toContain("VERCEL_AUTOMATION_BYPASS_SECRET is not set (owner gate G3)");
  });

  it("puts event values into env, never into script text", () => {
    // Every expression sits on an if/ref/env line; only the secret line is inside a script.
    const exprLines = code.split("\n").filter((l) => l.includes("${{"));
    for (const line of exprLines) {
      if (line.includes(`secrets.${SECRET}`)) continue;
      expect(line).toMatch(/^\s*(?:- )?(?:if|ref|TARGET_URL):/);
    }
    expect(code).toContain("TARGET_URL: ${{ github.event.deployment_status.target_url }}");
  });
});
