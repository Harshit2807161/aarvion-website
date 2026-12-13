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

describe(".github/workflows/lighthouse-preview.yml (untrusted: holds nothing)", () => {
  const y = code(".github/workflows/lighthouse-preview.yml");

  it("runs on deployment_status for a successful Preview only", () => {
    expect(y).toMatch(/^on:\s*\n\s+deployment_status:/m);
    expect(y).toContain("github.event.deployment_status.state == 'success'");
    expect(y).toContain("startsWith(github.event.deployment_status.environment, 'Preview')");
  });

  it("has no permission and no secret", () => {
    expect(y).toMatch(/^permissions: \{\}$/m);
    expect(y).not.toMatch(/secrets\./);
    expect(y).not.toMatch(/\bvars\./);
    expect(y).not.toContain("checkout");
  });

  it("puts the event value into env, never into script text", () => {
    const exprLines = y.split("\n").filter((l) => l.includes("${{"));
    for (const line of exprLines) {
      expect(line).toMatch(/^\s*(?:- )?(?:if|TARGET_URL):|^\s+github\.event\.deployment_status/);
    }
  });

  it("uploads only the URL file, for one day", () => {
    expect(y).toContain("path: preview.json");
    expect(y).toContain("retention-days: 1");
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
    expect(y).toMatch(/^permissions:\n {2}contents: read\n {2}actions: read\n {2}statuses: write\n/m);
    expect(y.replace("statuses: write", "")).not.toContain("write");
  });

  it("checks out the default branch, never the deployment, with no credentials or cache", () => {
    expect(y).toContain("ref: ${{ github.event.repository.default_branch }}");
    expect(y).toContain("persist-credentials: false");
    expect(y).not.toMatch(/deployment\.sha|deployment\.ref|github\.sha|head_branch|head_sha}}.*checkout/);
    expect(y).not.toMatch(/\bcache:/);
  });

  it("pins every action by commit SHA", () => {
    const uses = [...y.matchAll(/^\s*- uses: (\S+)/gm)].map((m) => m[1]!);
    expect(uses.length).toBeGreaterThanOrEqual(3);
    for (const u of uses) expect(u).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
    // And the comment next to each pin names the version it stands for.
    for (const line of raw.split("\n").filter((l) => /- uses: /.test(l))) expect(line).toMatch(/# v\d+/);
  });

  it("uploads nothing", () => {
    expect(y).not.toMatch(/upload-artifact|temporary-public-storage|lhci upload|lhci autorun/);
  });

  it("validates the recorded URL before any secret is used", () => {
    const iTarget = y.indexOf("id: target");
    const iSecret = y.indexOf(`secrets.${SECRET}`);
    expect(iTarget).toBeGreaterThan(0);
    expect(iSecret).toBeGreaterThan(iTarget);
    expect(y).toContain("scripts/lighthouse-target-run.ts recorded/preview.json");
    expect(y).toContain("PREVIEW_HOST_REGEX: ${{ vars.LIGHTHOUSE_PREVIEW_HOST_REGEX }}");
  });

  it("hands the dedicated secret to the collect step only, as an env var, never as a header", () => {
    expect(y).not.toMatch(/extraHeaders/i);
    expect(y).not.toContain("VERCEL_AUTOMATION_BYPASS_SECRET");
    const uses = y.split("\n").filter((l) => l.includes(`secrets.${SECRET}`));
    expect(uses).toEqual([`          ${SECRET}: \${{ secrets.${SECRET} }}`]);
    expect(y).not.toMatch(/\$\{\{\s*secrets\.(?!LHCI_BYPASS_SECRET)/);
    expect(step(y, "lhci collect")).toContain(`echo "::add-mask::$${SECRET}"`);
    for (const other of ["actions/checkout", "pnpm install", "lhci assert", "gh run download", "lighthouse-target-run", "gh api"]) {
      expect(step(y, other)).not.toContain(SECRET);
    }
    const printed = y
      .split("\n")
      .filter((l) => /\b(?:echo|printf|cat)\b/.test(l) && (l.includes(`$${SECRET}`) || l.includes(`\${${SECRET}`)))
      .filter((l) => !l.includes("::add-mask::"));
    expect(printed).toEqual([]);
  });

  it("fails with the gate message when the secret is empty", () => {
    expect(y).toContain("LHCI_BYPASS_SECRET is not set (owner gate G3)");
  });

  it("puts event values into env, never into script text", () => {
    for (const line of y.split("\n").filter((l) => l.includes("${{"))) {
      expect(line).toMatch(/^\s*(?:- )?(?:if|ref|GH_TOKEN|RUN_ID|REPO|SHA|STATE|RUN_URL|PREVIEW_HOST_REGEX|TARGET_URL|LHCI_BYPASS_SECRET):|^\s+github\.event\.workflow_run/);
    }
  });
});
