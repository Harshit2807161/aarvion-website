import { afterEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { proxy, config } from "./proxy.ts";
import { resetEnvForTests } from "./server/env.ts";

// The e2e harness always runs with ALLOW_MOCKS_IN_PROD_BUILD=1 (it needs /dev/outbox), so a
// mocks-forbidden production server cannot be e2e-tested. These tests run the proxy with the
// environment stubbed instead. The full production check is manual, without the flag:
//   pnpm build && pnpm start; curl -i localhost:3000/dev/styleguide /dev/outbox  (404), / (200)
const saved = { ...process.env };
function setEnv(vars: Record<string, string>) {
  for (const k of [
    "VERCEL_ENV",
    "NODE_ENV",
    "ALLOW_MOCKS_IN_PROD_BUILD",
    "MONGODB_URI",
    "MONGODB_DB",
  ])
    delete process.env[k];
  Object.assign(process.env, { NODE_ENV: "test", ...vars });
  resetEnvForTests();
}
const req = (path: string) => new NextRequest(new URL(path, "http://localhost:3000"));

afterEach(() => {
  process.env = { ...saved };
  resetEnvForTests();
});

describe("proxy (dev routes)", () => {
  it("matches /dev/*, /admin/* and /admin-viewer/*", () => {
    expect(config.matcher).toEqual([
      "/dev/:path*",
      "/admin",
      "/admin/:path*",
      "/admin-viewer/:path*",
    ]);
  });

  it("answers OPTIONS on an /admin-viewer file with 405, and lets GET through untouched", () => {
    setEnv({ NODE_ENV: "production" });
    const url = new URL("/admin-viewer/viewer.mjs", "http://localhost:3000");
    const res = proxy(new NextRequest(url, { method: "OPTIONS" }));
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, HEAD");
    const get = proxy(new NextRequest(url));
    expect(get.status).toBe(200);
    expect(get.headers.get("x-middleware-next")).toBe("1");
  });

  it("answers 404 for /dev pages when mocks are forbidden (production build)", () => {
    setEnv({ NODE_ENV: "production" });
    const res = proxy(req("/dev/outbox"));
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
  });

  it("answers 404 on the production database even in a mock-allowed build", () => {
    setEnv({ NODE_ENV: "production", ALLOW_MOCKS_IN_PROD_BUILD: "1", MONGODB_DB: "aarvion_prod" });
    expect(proxy(req("/dev/outbox")).status).toBe(404);
  });

  it("lets the request through when mocks are allowed", () => {
    setEnv({});
    const res = proxy(req("/dev/outbox"));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });
});

describe("proxy (admin CSP)", () => {
  const csp = (res: Response) => res.headers.get("content-security-policy") ?? "";
  const nonceOf = (value: string) => /'nonce-([^']+)'/.exec(value)?.[1];

  it("gives /admin documents a nonce CSP with 'strict-dynamic' and no 'unsafe-inline' script", () => {
    setEnv({});
    const res = proxy(req("/admin/orders"));
    const value = csp(res);
    expect(value).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]{20,}' 'strict-dynamic'(;|$)/);
    expect(value).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(value).toContain("frame-ancestors 'none'");
    expect(value).toContain("frame-src 'self'");
    expect(value).not.toMatch(/razorpay/);
  });

  it("puts the same CSP on the request, where Next reads the nonce to stamp its scripts", () => {
    setEnv({});
    const res = proxy(req("/admin"));
    expect(res.headers.get("x-middleware-override-headers")).toContain("content-security-policy");
    expect(res.headers.get("x-middleware-request-content-security-policy")).toBe(csp(res));
  });

  it("uses a fresh nonce per request", () => {
    setEnv({});
    const nonces = new Set(Array.from({ length: 20 }, () => nonceOf(csp(proxy(req("/admin"))))));
    expect(nonces.size).toBe(20);
  });

  it.each(["/ADMIN", "/Admin/orders", "/aDmIn/x"])("gives %s the nonce CSP too", (path) => {
    setEnv({});
    expect(csp(proxy(req(path)))).toMatch(/'nonce-[^']+' 'strict-dynamic'/);
  });

  it("leaves /administrator and /admin-viewer alone", () => {
    setEnv({});
    for (const path of ["/administrator", "/admin-viewer/pdf.html"])
      expect(csp(proxy(req(path)))).toBe("");
  });

  it("serves admin even where mocks are forbidden (the dev-route 404 is for /dev only)", () => {
    setEnv({ NODE_ENV: "production" });
    const res = proxy(req("/admin"));
    expect(res.status).toBe(200);
    expect(csp(res)).not.toContain("'unsafe-eval'");
  });

  it("allows 'unsafe-eval' only under `next dev`", () => {
    setEnv({ NODE_ENV: "development" });
    expect(csp(proxy(req("/admin")))).toContain("'unsafe-eval'");
  });

  // Next's middleware matcher is case-sensitive (a built server confirmed it: /ADMIN reaches the
  // app without the proxy), so a case variant is NOT matched here and relies on the static
  // fallback CSP in the header table (security-headers.test.ts pins that).
  it("matches /admin and everything under it, and not case variants or the storefront", async () => {
    const { getPathMatch } = await import("next/dist/shared/lib/router/utils/path-match");
    const matches = (path: string) =>
      (config.matcher as string[]).some(
        (m) => getPathMatch(m, { sensitive: true })(path) !== false,
      );
    for (const path of ["/admin", "/admin/orders", "/admin/orders/AAR-2611-00042", "/dev/outbox"])
      expect(matches(path), path).toBe(true);
    for (const path of ["/ADMIN", "/Admin/orders", "/aDmIn"])
      expect(matches(path), path).toBe(false);
    for (const path of ["/", "/administrator", "/api/admin/me"])
      expect(matches(path), path).toBe(false);
    // /admin-viewer is matched only for its OPTIONS answer: it never gets the admin nonce CSP.
    expect(matches("/admin-viewer/pdf.html")).toBe(true);
    const viewer = proxy(req("/admin-viewer/pdf.html"));
    expect(viewer.headers.get("content-security-policy")).toBeNull();
  });
});
