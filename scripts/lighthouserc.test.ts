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
