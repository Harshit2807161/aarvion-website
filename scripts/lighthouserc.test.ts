import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");

type Matrix = { matchingUrlPattern: string; assertions: Record<string, unknown> };
type Rc = {
  ci: {
    collect?: {
      url?: string[];
      numberOfRuns?: number;
      settings?: Record<string, unknown>;
      puppeteerScript?: string;
    };
    assert?: { preset?: string; assertions?: unknown; assertMatrix?: Matrix[] };
    upload?: unknown;
  };
};
const preview = JSON.parse(read("lighthouserc.json")) as Rc;
const production = JSON.parse(read("lighthouserc.production.json")) as Rc;

const median = { aggregationMethod: "median" };
const BUDGETS = {
  "categories:performance": ["error", { minScore: 0.9, ...median }],
  "categories:accessibility": ["error", { minScore: 0.95, ...median }],
  "categories:best-practices": ["error", { minScore: 0.9, ...median }],
  "largest-contentful-paint": ["error", { maxNumericValue: 2500, ...median }],
  "cumulative-layout-shift": ["error", { maxNumericValue: 0.1, ...median }],
  "total-blocking-time": ["error", { maxNumericValue: 200, ...median }],
};
const SEO = (level: string) => ({ "categories:seo": [level, { minScore: 0.9, ...median }] });
const PATHS = ["/", "/category/cardiology", "/product/sacuwin-100", "/login", "/cart", "/legal/privacy"];
const INDEXABLE = ["/", "/category/cardiology", "/product/sacuwin-100", "/legal/privacy"];
const NOINDEX = ["/login", "/cart"];

const matching = (rc: Rc, p: string) =>
  rc.ci.assert!.assertMatrix!.filter((m) => new RegExp(m.matchingUrlPattern).test(`https://x.vercel.app${p}`));

describe.each([
  ["lighthouserc.json", preview],
  ["lighthouserc.production.json", production],
])("%s (the section 9 mobile budgets)", (_name, rc) => {
  it("asserts the budgets on every URL, as the median of the runs", () => {
    const [first] = rc.ci.assert!.assertMatrix!;
    expect(first).toEqual({ matchingUrlPattern: ".*", assertions: BUDGETS });
  });

  it("uses no preset and no flat assertions, so only the matrix applies", () => {
    expect(rc.ci.assert?.preset).toBeUndefined();
    expect(rc.ci.assert?.assertions).toBeUndefined();
  });

  it("runs the mobile preset three times on the six paths", () => {
    expect(rc.ci.collect?.settings?.preset).toBeUndefined();
    expect(rc.ci.collect?.settings?.formFactor).toBeUndefined();
    expect(rc.ci.collect?.numberOfRuns).toBe(3);
    expect(rc.ci.collect?.url).toEqual(PATHS);
  });

  it("has no upload target and sends no header on every request", () => {
    const text = JSON.stringify(rc);
    expect(rc.ci).not.toHaveProperty("upload");
    expect(text).not.toContain("temporary-public-storage");
    expect(text).not.toMatch(/extraHeaders|x-vercel-protection-bypass/i);
  });

  it("blocks the third-party hosts (the CSP's, and the Vercel toolbar)", () => {
    expect(rc.ci.collect?.settings?.blockedUrlPatterns).toEqual([
      "https://checkout.razorpay.com/*",
      "https://api.razorpay.com/*",
      "https://vercel.com/*",
      "https://vercel.live/*",
    ]);
    expect(rc.ci.collect?.puppeteerScript).toBe("./scripts/lighthouse-bypass.cjs");
  });

  it("keeps Chrome's sandbox on", () => {
    expect(JSON.stringify(rc)).not.toMatch(/no-sandbox|disable-setuid-sandbox|puppeteerLaunchOptions/);
  });
});

describe("the SEO ruling", () => {
  it("only warns on a Preview, where every page is noindex", () => {
    expect(preview.ci.assert!.assertMatrix![1]).toEqual({
      matchingUrlPattern: ".*",
      assertions: SEO("warn"),
    });
    expect(JSON.stringify(preview.ci.assert!.assertMatrix)).not.toContain('"categories:seo":["error"');
  });

  it("errors in a production run only on indexable URLs, never /login or /cart", () => {
    const seoEntries = (p: string) => matching(production, p).filter((m) => "categories:seo" in m.assertions);
    for (const p of INDEXABLE) {
      expect(seoEntries(p).map((m) => m.assertions)).toEqual([SEO("error")]);
    }
    for (const p of NOINDEX) expect(seoEntries(p)).toEqual([]);
  });
});

// The workflow YAML without comment lines, so a comment can explain a word the checks forbid.
const code = (f: string) =>
  read(f)
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");
const step = (text: string, needle: string) =>
  text.split(/\n {6}- /).find((s) => s.includes(needle)) ?? "";
const SECRET = "LHCI_BYPASS_SECRET";

describe(".github/workflows/lighthouse-preview.yml (untrusted: a trigger only)", () => {
  const y = code(".github/workflows/lighthouse-preview.yml");

  it("runs on deployment_status for a successful Preview only", () => {
    expect(y).toMatch(/^on:\s*\n\s+deployment_status:/m);
    expect(y).toContain("github.event.deployment_status.state == 'success'");
    expect(y).toContain("startsWith(github.event.deployment_status.environment, 'Preview')");
  });

  it("has no permission, no secret, no variable, no checkout, no artifact and no event value in a script", () => {
    expect(y).toMatch(/^permissions: \{\}$/m);
    expect(y).not.toMatch(/secrets\.|\bvars\./);
    expect(y).not.toMatch(/checkout|upload-artifact|actions\/cache/);
    const exprLines = y.split("\n").filter((l) => l.includes("${{"));
    expect(exprLines.filter((l) => !/^\s*(?:- )?if:|^\s+github\.event\./.test(l))).toEqual([]);
  });
});

describe(".github/workflows/lighthouse.yml (trusted: holds the secret)", () => {
  const y = code(".github/workflows/lighthouse.yml");
  const raw = read(".github/workflows/lighthouse.yml");

  it("runs from workflow_run, so the default branch's file, for the recording workflow only", () => {
    expect(y).toMatch(/^on:\s*\n\s+workflow_run:/m);
    expect(y).toContain('workflows: ["Lighthouse preview"]');
    expect(y).toContain("github.event.workflow_run.event == 'deployment_status'");
    expect(y).not.toMatch(/deployment_status:|pull_request/);
    expect(y).toMatch(/^ {2}lighthouse:/m);
    expect(y).toContain("timeout-minutes: 15");
    expect(read(".github/workflows/lighthouse-preview.yml")).toContain("name: Lighthouse preview");
  });

  it("holds the least permissions it needs (R18)", () => {
    expect(y).toMatch(/^permissions:\n {2}contents: read\n {2}deployments: read\n {2}pull-requests: read\n {2}statuses: write\n/m);
    expect(y.replace("statuses: write", "")).not.toContain("write");
  });

  it("checks out the default branch, never the deployment, with no credentials or cache", () => {
    expect(y).toContain("ref: ${{ github.event.repository.default_branch }}");
    expect(y).toContain("persist-credentials: false");
    expect(y).not.toMatch(/deployment\.sha|deployment\.ref|github\.sha|head_branch/);
    expect(y).not.toMatch(/\bcache:/);
  });

  it("pins every action by commit SHA, with the version in a comment", () => {
    const uses = [...y.matchAll(/^\s*- uses: (\S+)/gm)].map((m) => m[1]!);
    expect(uses.length).toBeGreaterThanOrEqual(3);
    for (const u of uses) expect(u).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
    for (const line of raw.split("\n").filter((l) => /- uses: /.test(l))) {
      expect(line).toMatch(/# v\d+/);
    }
  });

  it("uploads and downloads nothing, and never reads a recorded value", () => {
    expect(y).not.toMatch(
      /upload-artifact|download-artifact|gh run download|temporary-public-storage|lhci upload|lhci autorun/,
    );
  });

  it("gates before any secret: same repository, trusted authors, Vercel's own deployment, pinned host suffix", () => {
    const gate = step(y, "id: gate");
    expect(gate).not.toMatch(/HEAD_REPO|head_repository/);
    expect(gate).toContain("SHA: ${{ github.event.workflow_run.head_sha }}");
    expect(gate).toContain("HOST_SUFFIX: ${{ vars.LIGHTHOUSE_PREVIEW_HOST_SUFFIX }}");
    expect(gate).toContain("scripts/lighthouse-gate-run.ts");
    expect(y.indexOf("id: gate")).toBeLessThan(y.indexOf(`secrets.${SECRET}`));
    for (const needle of ["Write the bypass secret", "Collect", "Assert the budgets", "Install"]) {
      expect(step(y, needle)).toContain("steps.gate.outputs.trusted == 'true'");
    }
    expect(y).toContain("TARGET_URL: ${{ steps.gate.outputs.url }}");
  });

  it("keeps the dedicated secret out of Chrome's environment: a 0600 file, removed afterwards", () => {
    expect(y).not.toMatch(/extraHeaders/i);
    expect(y).not.toContain("VERCEL_AUTOMATION_BYPASS_SECRET");
    const uses = y.split("\n").filter((l) => l.includes(`secrets.${SECRET}`));
    expect(uses).toEqual([`          ${SECRET}: \${{ secrets.${SECRET} }}`]);
    expect(y).not.toMatch(/\$\{\{\s*secrets\.(?!LHCI_BYPASS_SECRET)/);
    const write = step(y, "Write the bypass secret");
    expect(write).toContain(`echo "::add-mask::$${SECRET}"`);
    expect(write).toContain("umask 077");
    const collect = step(y, "lhci collect");
    expect(collect).toContain("LHCI_BYPASS_SECRET_FILE: ${{ steps.secret.outputs.file }}");
    expect(collect).not.toMatch(/LHCI_BYPASS_SECRET(?!_FILE)/);
    expect(step(y, "Remove the secret file")).toContain('"$SECRET_FILE"');
    for (const other of ["actions/checkout", "Install", "lhci assert", "id: gate", "gh api"]) {
      expect(step(y, other)).not.toMatch(/LHCI_BYPASS_SECRET(?!_FILE)/);
    }
    const printed = y
      .split("\n")
      .filter((l) => /\b(?:echo|printf|cat)\b/.test(l) && (l.includes(`$${SECRET}`) || l.includes(`\${${SECRET}`)))
      .filter((l) => !l.includes("::add-mask::") && !l.includes('> "$RUNNER_TEMP'));
    expect(printed).toEqual([]);
  });

  it("fails with the gate message when the secret is empty", () => {
    expect(y).toContain("LHCI_BYPASS_SECRET is not set (owner gate G3)");
  });

  it("does not turn Chrome's sandbox off", () => {
    expect(y).not.toMatch(/no-sandbox|disable-setuid-sandbox/);
    expect(y).toContain("kernel.apparmor_restrict_unprivileged_userns=0");
  });

  it("posts the status for the deployed commit only, and says when it skipped", () => {
    const status = step(y, "Report the result");
    expect(status).toContain("SHA: ${{ github.event.workflow_run.head_sha }}");
    expect(status).toContain("context=lighthouse");
    expect(status).toContain("Skipped: fork pull request");
    expect(status.match(/statuses\/\$SHA/g)).toHaveLength(1);
  });

  it("posts error, never success, when the gate or a lookup failed", () => {
    const status = step(y, "Report the result");
    expect(status).toContain("if: ${{ always() }}");
    expect(status).toContain("GATE_OUTCOME: ${{ steps.gate.outcome }}");
    expect(status).toMatch(/GATE_OUTCOME" != "success" \]; then\n\s+post error /);
    expect(status).toMatch(/REASON" = "fork" \]; then[\s\S]*post success "Skipped/);
    expect(status).toMatch(/REASON" = "no_pr" \]; then\n\s+post error "Open a PR, then re-run Lighthouse"/);
    expect(status).toMatch(/TRUSTED" != "true" \]; then\n\s+post error "Needs a maintainer re-run"/);
    expect(status.match(/post success/g)).toHaveLength(2);
    expect(status.indexOf("Skipped")).toBeGreaterThan(status.indexOf('REASON" = "fork"'));
  });

  it("does not overwrite an earlier failure or error with a skip", () => {
    const status = step(y, "Report the result");
    expect(status).toContain("failure|error) echo \"Keeping");
    expect(status).toContain('commits/$SHA/status"');
    expect(status).not.toContain("commits/$SHA/statuses");
  });

  it("serializes per commit and reads the secret from the lighthouse Environment", () => {
    expect(y).toMatch(/^ {4}environment: lighthouse$/m);
    expect(y).toMatch(/concurrency:\n {6}group: lighthouse-\$\{\{ github\.event\.workflow_run\.head_sha \}\}\n {6}cancel-in-progress: false/);
  });

  it("puts event values into env, never into script text", () => {
    for (const line of y.split("\n").filter((l) => l.includes("${{"))) {
      expect(line).toMatch(
        /^\s*(?:- )?(?:if|ref|group|GATE_OUTCOME|REASON|GH_TOKEN|REPO|SHA|HOST_SUFFIX|TARGET_URL|TRUSTED|JOB_STATUS|RUN_URL|SECRET_FILE|LHCI_BYPASS_SECRET|LHCI_BYPASS_SECRET_FILE):|^\s+github\.event\.workflow_run/,
      );
    }
  });
});
