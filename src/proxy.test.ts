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
const ADMIN_ANY_CASE =
  "/(/*(?:[aA]|%[46]1)(?:[dD]|%[46]4)(?:[mM]|%[46][dD])(?:[iI]|%[46]9)(?:[nN]|%[46][eE])(?:/.*)?)";
// Concatenated, not `new URL(path, base)`: "//admin" must stay a path, not a host.
const req = (path: string) => new NextRequest(new URL(`http://localhost:3000${path}`));

afterEach(() => {
  process.env = { ...saved };
  resetEnvForTests();
});

describe("proxy (dev routes)", () => {
  it("matches /dev/* and /admin/* in any letter case, encoding or leading slashes", () => {
    expect(config.matcher).toEqual(["/dev/:path*", ADMIN_ANY_CASE]);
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

  it.each(["/%61dmin", "/%41DMIN/orders", "//admin", "/admin/", "///Admin/x", "/%2561dmin"])(
    "decides on the decoded, normalised path: %s",
    (path) => {
      setEnv({});
      const expected = path === "/%2561dmin" ? "" : "nonce";
      const value = csp(proxy(req(path)));
      if (expected) expect(value).toMatch(/'nonce-[^']+' 'strict-dynamic'/);
      else expect(value).toBe("");
    },
  );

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
  // app without a lowercase-only proxy), so the matcher spells out every case. With no static admin
  // CSP in the header table (H16 I2), the proxy's nonce policy is the only one an admin path gets.
  it("matches /admin and everything under it in any case, and not /admin-viewer or the storefront", async () => {
    const { getPathMatch } = await import("next/dist/shared/lib/router/utils/path-match");
    const matches = (path: string) =>
      (config.matcher as string[]).some(
        (m) => getPathMatch(m, { sensitive: true })(path) !== false,
      );
    for (const path of ["/admin", "/admin/orders", "/admin/orders/AAR-2611-00042", "/dev/outbox"])
      expect(matches(path), path).toBe(true);
    for (const path of ["/ADMIN", "/Admin/orders", "/aDmIn", "/ADMIN/"])
      expect(matches(path), path).toBe(true);
    // Percent-encoded letters and doubled slashes reach the proxy too (it decides on the decoded path).
    for (const path of ["/%61dmin", "/%41%44MIN/x", "/adm%69n", "//admin", "///admin/orders"])
      expect(matches(path), path).toBe(true);
    for (const path of ["/", "/admin-viewer/pdf.html", "/administrator", "/api/admin/me"])
      expect(matches(path), path).toBe(false);
  });
});
