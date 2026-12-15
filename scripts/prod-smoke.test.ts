import { describe, expect, it } from "vitest";
import { START_PAGES } from "../e2e/helpers/pages.ts";
import { PENDING_ROUTES } from "../src/config/routes.ts";
import {
  buildCsp,
  classify,
  INLINE_MODE,
  securityHeaderRules,
} from "../src/config/security-headers.ts";
import { smokeChecks, type SmokeResult } from "./prod-smoke.ts";

const BASE = new URL("https://shop.example.com");

type Canned = { status: number; headers: Record<string, string>; body: string };

/** What the H1 table says a response for `path` carries on `base` (the admin CSP gets a nonce, as src/proxy.ts sends). */
function tableHeaders(path: string, onVercel = true): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rule of securityHeaderRules({ dev: false, onVercel })) {
    if (!new RegExp(`^${rule.source}$`, "i").test(path)) continue;
    for (const { key, value } of rule.headers) out[key.toLowerCase()] = value;
  }
  if (classify(path) === "admin") {
    out["content-security-policy"] = buildCsp("admin", {
      dev: false,
      onVercel,
      inlineMode: INLINE_MODE,
      nonce: "bm9uY2U=",
    });
  }
  return out;
}

const html = (body: string) => `<!doctype html><html><head>${body}</head><body></body></html>`;
const PRODUCT_HEAD = [
  '<meta property="og:title" content="Sacuwin 100 | Aarvion"/>',
  '<meta property="og:image" content="https://shop.example.com/media/sacuwin-100.png"/>',
  `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "Product", name: "Sacuwin 100" })}</script>`,
].join("");

/** A healthy production site, as canned responses keyed by path. */
function goodSite(): Map<string, Canned> {
  const site = new Map<string, Canned>();
  const put = (path: string, status: number, body: string, extra: Record<string, string> = {}) =>
    site.set(path, { status, body, headers: { ...tableHeaders(path), ...extra } });
  for (const page of START_PAGES) {
    if ((PENDING_ROUTES as readonly string[]).includes(page)) continue;
    put(page, 200, html(page.startsWith("/product/") ? PRODUCT_HEAD : ""));
  }
  put("/api/health", 200, JSON.stringify({ status: "ok", version: "0.1.0", db: "ok" }));
  put("/robots.txt", 200, "User-agent: *\nAllow: /\nSitemap: https://shop.example.com/sitemap.xml\n");
  put(
    "/sitemap.xml",
    200,
    "<urlset><url><loc>https://shop.example.com/</loc></url><url><loc>https://shop.example.com/product/sacuwin-100</loc></url></urlset>",
  );
  put("/dev/outbox", 404, "Not found");
  put("/api/admin/me", 401, "{}");
  put("/api/auth/me", 401, "{}");
  put("/admin", 307, "");
  put("/admin-viewer/pdf.html", 404, "");
  return site;
}

function fakeFetch(site: Map<string, Canned>, seen: Request[] = []): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    seen.push(req);
    const url = new URL(req.url);
    const hit = site.get(url.pathname);
    if (!hit) return new Response("missing", { status: 404 });
    return new Response(hit.body, { status: hit.status, headers: hit.headers });
  }) as typeof fetch;
}

const failed = (rs: SmokeResult[]) => rs.filter((r) => !r.ok);

describe("smokeChecks", () => {
  it("passes every check against a healthy site", async () => {
    const results = await smokeChecks(BASE, fakeFetch(goodSite()));
    expect(failed(results)).toEqual([]);
    const names = results.map((r) => r.check).join("\n");
    for (const cls of ["store", "api", "admin", "adminViewer"]) expect(names).toContain(cls);
    expect(names).toContain("/api/health");
    expect(names).toContain("/robots.txt");
  });

  it("sends no cookie, no secret and no body, and only GETs", async () => {
    const seen: Request[] = [];
    await smokeChecks(BASE, fakeFetch(goodSite(), seen));
    expect(seen.length).toBeGreaterThan(10);
    for (const req of seen) {
      expect(req.method).toBe("GET");
      expect([...req.headers.keys()].filter((k) => /cookie|authorization|secret|token/i.test(k))).toEqual([]);
      expect(req.body).toBeNull();
    }
  });

  it("fails the sitemap check when it names localhost", async () => {
    const site = goodSite();
    site.get("/sitemap.xml")!.body = "<urlset><url><loc>http://localhost:3000/</loc></url></urlset>";
    const bad = failed(await smokeChecks(BASE, fakeFetch(site)));
    expect(bad.map((r) => r.check)).toEqual(["/sitemap.xml"]);
    expect(bad[0]!.detail).toContain("localhost");
  });

  it("fails the headers check, naming the class, when HSTS is missing", async () => {
    const site = goodSite();
    delete site.get("/")!.headers["strict-transport-security"];
    const bad = failed(await smokeChecks(BASE, fakeFetch(site)));
    expect(bad).toHaveLength(1);
    expect(bad[0]!.check).toContain("store");
    expect(bad[0]!.detail).toContain("strict-transport-security");
  });

  it("fails when a CSP is sent twice (the joined value no longer matches)", async () => {
    const site = goodSite();
    const api = site.get("/api/health")!;
    api.headers["content-security-policy"] += ", " + api.headers["content-security-policy"];
    expect(failed(await smokeChecks(BASE, fakeFetch(site))).map((r) => r.check)).toEqual([
      expect.stringContaining("api"),
    ]);
  });

  it("fails on x-powered-by", async () => {
    const site = goodSite();
    site.get("/")!.headers["x-powered-by"] = "Next.js";
    const bad = failed(await smokeChecks(BASE, fakeFetch(site)));
    expect(bad.map((r) => r.check)).toContain("no x-powered-by");
  });

  it("fails a page that is not 200, the health check on a down database, and a reachable dev outbox", async () => {
    const site = goodSite();
    site.get("/contact")!.status = 500;
    site.get("/api/health")!.status = 503;
    site.get("/api/health")!.body = JSON.stringify({ status: "degraded", db: "down" });
    site.get("/dev/outbox")!.status = 200;
    const names = failed(await smokeChecks(BASE, fakeFetch(site))).map((r) => r.check);
    expect(names).toEqual(expect.arrayContaining(["page /contact", "/api/health", "/dev/outbox"]));
  });

  it("fails the product metadata when og:image is not absolute https on the base host", async () => {
    for (const bad of [
      "http://shop.example.com/a.png",
      "/media/a.png",
      "https://other.example.com/a.png",
    ]) {
      const site = goodSite();
      const page = site.get("/product/sacuwin-100")!;
      page.body = page.body.replace(/og:image" content="[^"]+"/, `og:image" content="${bad}"`);
      const names = failed(await smokeChecks(BASE, fakeFetch(site))).map((r) => r.check);
      expect(names, bad).toEqual(["product metadata"]);
    }
  });

  it("fails the product metadata on a second ld+json block or a missing og:title", async () => {
    const site = goodSite();
    const page = site.get("/product/sacuwin-100")!;
    page.body = page.body.replace("</head>", '<script type="application/ld+json">{}</script></head>');
    expect((failed(await smokeChecks(BASE, fakeFetch(site))))[0]!.check).toBe("product metadata");
    const site2 = goodSite();
    const p2 = site2.get("/product/sacuwin-100")!;
    p2.body = p2.body.replace(/<meta property="og:title"[^>]*>/, "");
    expect((failed(await smokeChecks(BASE, fakeFetch(site2))))[0]!.check).toBe("product metadata");
  });

  it("fails when the auth probes are answered 200 without a cookie", async () => {
    const site = goodSite();
    site.get("/api/auth/me")!.status = 200;
    site.get("/api/admin/me")!.status = 200;
    expect(failed(await smokeChecks(BASE, fakeFetch(site))).map((r) => r.check)).toEqual([
      "/api/admin/me is 401",
      "/api/auth/me is 401",
    ]);
  });

  it("fails a check that never answers, after the timeout, instead of hanging", async () => {
    const hang = ((_url: unknown, init?: RequestInit) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      })) as typeof fetch;
    const results = await smokeChecks(BASE, hang, { timeoutMs: 20 });
    expect(failed(results).length).toBe(results.length);
    expect(results[0]!.detail).toContain("timed out after");
  });

  it("fails a check whose body read is cut off, without throwing", async () => {
    const cut = (async () => ({
      status: 200,
      headers: new Headers(),
      text: () => Promise.reject(new TypeError("terminated")),
    })) as unknown as typeof fetch;
    const results = await smokeChecks(BASE, cut);
    expect(failed(results).length).toBe(results.length);
  });

  it("prints the expected and received value of a header that differs", async () => {
    const site = goodSite();
    site.get("/")!.headers["strict-transport-security"] = "max-age=63072000; includeSubDomains; preload";
    const bad = failed(await smokeChecks(BASE, fakeFetch(site)));
    expect(bad[0]!.detail).toContain("expected [max-age=63072000; includeSubDomains]");
    expect(bad[0]!.detail).toContain("received [max-age=63072000; includeSubDomains; preload]");
  });

  it("reports a network error as a failed check, not a throw", async () => {
    const results = await smokeChecks(BASE, (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch);
    expect(failed(results).length).toBe(results.length);
    expect(results.every((r) => !r.detail.includes("undefined"))).toBe(true);
  });
});

describe("smokeChecks on localhost", () => {
  const LOCAL = new URL("http://localhost:3100");
  it("skips the https-only checks and says so", async () => {
    const site = new Map<string, Canned>();
    for (const [path, c] of goodSite()) {
      site.set(path, { ...c, headers: { ...c.headers, ...tableHeaders(path, false) } });
    }
    site.get("/robots.txt")!.body = "User-agent: *\nDisallow: /\n";
    site.get("/sitemap.xml")!.body =
      "<urlset><url><loc>http://localhost:3100/</loc></url></urlset>";
    const page = site.get("/product/sacuwin-100")!;
    page.body = page.body.replace("https://shop.example.com", "http://localhost:3100");
    site.get("/dev/outbox")!.status = 200; // mocks are allowed on a local build
    const results = await smokeChecks(LOCAL, fakeFetch(site));
    expect(failed(results)).toEqual([]);
    expect(results.some((r) => /local run/i.test(r.detail))).toBe(true);
  });
});
