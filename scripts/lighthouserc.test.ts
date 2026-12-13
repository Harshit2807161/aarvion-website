import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const rc = JSON.parse(readFileSync(path.join(root, "lighthouserc.json"), "utf8")) as {
  ci: {
    collect?: { url?: string[]; numberOfRuns?: number; settings?: Record<string, unknown>; puppeteerScript?: string };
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

  it("never sends a header on every request, and blocks the third-party hosts the CSP allows", () => {
    const text = JSON.stringify(rc);
    expect(text).not.toMatch(/extraHeaders/i);
    expect(text.toLowerCase()).not.toContain("x-vercel-protection-bypass");
    expect(rc.ci.collect?.settings?.blockedUrlPatterns).toEqual([
      "https://checkout.razorpay.com/*",
      "https://api.razorpay.com/*",
      "https://vercel.com/*",
    ]);
  });

  it("gets the bypass cookie through the puppeteer script", () => {
    expect(rc.ci.collect?.puppeteerScript).toBe("./scripts/lighthouse-bypass.cjs");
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

  it("hands the bypass secret to the collect step only, as an env var, never as a header", () => {
    expect(code).not.toMatch(/extraHeaders/i);
    const uses = code.split("\n").filter((l) => l.includes(`secrets.${SECRET}`));
    expect(uses).toEqual([`          LH_BYPASS_SECRET: \${{ secrets.${SECRET} }}`]);
    expect(code).not.toMatch(/\$\{\{\s*secrets\.(?!VERCEL_AUTOMATION_BYPASS_SECRET)/);
    const step = (needle: string) => code.split(/\n {6}- /).find((s) => s.includes(needle)) ?? "";
    expect(step("lhci collect")).toContain("LH_BYPASS_SECRET");
    expect(step("lhci collect")).toContain('echo "::add-mask::$LH_BYPASS_SECRET"');
    for (const other of ["actions/checkout", "pnpm install", "lhci assert"]) {
      expect(step(other)).not.toContain("LH_BYPASS_SECRET");
    }
    // The secret is never echoed or printed, apart from the line that masks it.
    const printed = code
      .split("\n")
      .filter((l) => /\b(?:echo|printf|cat)\b/.test(l) && l.includes("LH_BYPASS_SECRET"))
      .filter((l) => !l.includes("::add-mask::"));
    expect(printed).toEqual([]);
  });

  it("fails with the gate message when the secret is empty", () => {
    expect(code).toContain("VERCEL_AUTOMATION_BYPASS_SECRET is not set (owner gate G3)");
  });

  it("puts event values into env, never into script text", () => {
    // Every expression sits on an if/ref/env line; only the secret line is inside a script.
    const exprLines = code.split("\n").filter((l) => l.includes("${{"));
    for (const line of exprLines) {
      expect(line).toMatch(/^\s*(?:- )?(?:if|ref|TARGET_URL|LH_BYPASS_SECRET):/);
    }
    expect(code).toContain("TARGET_URL: ${{ github.event.deployment_status.target_url }}");
  });
});

describe("scripts/lighthouse-bypass.cjs", () => {
  type Fake = { goto: string[]; closed: boolean };
  function fakeBrowser(cookieNames: string[], seen: Fake) {
    return {
      newPage: async () => ({
        goto: async (u: string) => void seen.goto.push(u),
        cookies: async () => cookieNames.map((name) => ({ name })),
        close: async () => void (seen.closed = true),
      }),
    };
  }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const script = require("./lighthouse-bypass.cjs") as (b: unknown, c: { url: string }) => Promise<void>;
  const url = "https://aarvion-git-x.vercel.app/cart";

  it("does nothing without the secret (a local run)", async () => {
    delete process.env.LH_BYPASS_SECRET;
    const seen: Fake = { goto: [], closed: false };
    await script(fakeBrowser([], seen), { url });
    expect(seen.goto).toEqual([]);
  });

  it("visits only the Preview with the secret and asks for the cookie", async () => {
    process.env.LH_BYPASS_SECRET = "s3cret-value";
    const seen: Fake = { goto: [], closed: false };
    await script(fakeBrowser(["_vercel_jwt"], seen), { url });
    delete process.env.LH_BYPASS_SECRET;
    expect(seen.goto).toHaveLength(1);
    const u = new URL(seen.goto[0]!);
    expect(u.origin + u.pathname).toBe(url);
    expect(u.searchParams.get("x-vercel-protection-bypass")).toBe("s3cret-value");
    expect(u.searchParams.get("x-vercel-set-bypass-cookie")).toBe("samesitenone");
    expect(seen.closed).toBe(true);
  });

  it("fails without echoing the URL or the secret when no cookie arrives", async () => {
    process.env.LH_BYPASS_SECRET = "s3cret-value";
    const seen: Fake = { goto: [], closed: false };
    const err = await script(fakeBrowser([], seen), { url }).then(
      () => undefined,
      (e: Error) => e,
    );
    delete process.env.LH_BYPASS_SECRET;
    expect(err?.message).toBeTruthy();
    expect(err?.message).not.toContain("s3cret-value");
    expect(err?.message).not.toContain("vercel.app");
    expect(seen.closed).toBe(true);
  });
});
