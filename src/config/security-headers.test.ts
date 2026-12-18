import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { FILM_FLAG_SCRIPT } from "@/components/film/film-root";
import { headerValues, matchingRules } from "../../tests/helpers/next-header-match";
import {
  buildCsp,
  classify,
  FILM_FLAG_SHA256,
  INLINE_MODE,
  securityHeaderRules,
} from "./security-headers";

// Business values (plan "Global Constraints"), verbatim.
const STORE =
  "default-src 'self'; script-src 'self' 'unsafe-inline' https://checkout.razorpay.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' https://vercel.com/api/blob/; frame-src 'self' https://api.razorpay.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; manifest-src 'self'";
const NONCE = "dGVzdC1ub25jZQ==";
const ADMIN =
  // built per request by src/proxy.ts: a nonce and 'strict-dynamic', no 'unsafe-inline'
  `default-src 'self'; script-src 'self' 'nonce-${NONCE}' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; manifest-src 'self'`;
const ADMIN_FALLBACK = ADMIN.replace(` 'nonce-${NONCE}' 'strict-dynamic'`, "");
const VIEWER = // D16's ruling, byte for byte.
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src blob: data:; font-src 'self' data:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";
const API = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

const PROD = { dev: false, onVercel: true, inlineMode: "unsafe-inline" } as const;
const ADMIN_OPTS = { ...PROD, nonce: NONCE };
const directive = (csp: string, name: string) =>
  csp.split("; ").find((d) => d === name || d.startsWith(`${name} `));

describe("buildCsp", () => {
  it("store: the business value plus upgrade-insecure-requests on Vercel", () => {
    expect(buildCsp("store", PROD)).toBe(`${STORE}; upgrade-insecure-requests`);
    expect(buildCsp("store", { ...PROD, onVercel: false })).toBe(STORE);
  });

  it("admin: no Razorpay, no Blob, frames only itself", () => {
    const csp = buildCsp("admin", { ...ADMIN_OPTS, onVercel: false });
    expect(csp).toBe(ADMIN);
    expect(csp).not.toMatch(/razorpay|vercel\.com/);
    expect(directive(csp, "frame-src")).toBe("frame-src 'self'");
    expect(buildCsp("admin", ADMIN_OPTS)).toBe(`${ADMIN}; upgrade-insecure-requests`);
  });

  it("admin: scripts need the request's nonce; 'unsafe-inline' is gone in every inline mode", () => {
    for (const inlineMode of ["unsafe-inline", "hash"] as const) {
      const script = directive(buildCsp("admin", { ...ADMIN_OPTS, inlineMode }), "script-src");
      expect(script).toBe(`script-src 'self' 'nonce-${NONCE}' 'strict-dynamic'`);
    }
    const other = buildCsp("admin", { ...ADMIN_OPTS, nonce: "b3RoZXI=" });
    expect(other).toContain("'nonce-b3RoZXI='");
    expect(other).not.toContain(NONCE);
  });

  it("admin without a nonce is the strict fallback: scripts 'self' only, never 'unsafe-inline'", () => {
    const csp = buildCsp("admin", { ...PROD, onVercel: false });
    expect(csp).toBe(ADMIN_FALLBACK);
    expect(directive(csp, "script-src")).toBe("script-src 'self'");
    expect(directive(csp, "script-src")).not.toMatch(/unsafe-inline|nonce|strict-dynamic/);
  });

  it("the storefront CSP has no nonce and no 'strict-dynamic' (its pages stay static)", () => {
    expect(buildCsp("store", { ...ADMIN_OPTS })).not.toMatch(/nonce|strict-dynamic/);
  });

  it("viewer and API are fixed strings", () => {
    for (const opts of [PROD, { dev: true, onVercel: false, inlineMode: "hash" } as const]) {
      expect(buildCsp("adminViewer", opts)).toBe(VIEWER);
      expect(buildCsp("api", opts)).toBe(API);
    }
  });

  it("next dev adds 'unsafe-eval' and ws: to documents only", () => {
    for (const cls of ["store", "admin"] as const) {
      const csp = buildCsp(cls, { ...ADMIN_OPTS, dev: true });
      expect(directive(csp, "script-src")).toContain("'unsafe-eval'");
      expect(directive(csp, "connect-src")).toContain(" ws:");
    }
  });

  it("no production policy has 'unsafe-eval', a wildcard or a scheme-only network source", () => {
    for (const cls of ["store", "admin", "adminViewer", "api"] as const)
      for (const onVercel of [true, false])
        for (const inlineMode of ["unsafe-inline", "hash"] as const) {
          const csp = buildCsp(cls, { dev: false, onVercel, inlineMode, nonce: NONCE });
          expect(csp).not.toContain("'unsafe-eval'");
          expect(csp).not.toContain("*");
          expect(`${csp};`).not.toMatch(/ (https?|wss?):[; ]/);
          expect(csp).not.toContain("http:");
        }
  });

  it("hash mode allows the film flag script by hash, not every inline script", () => {
    const sha = `sha256-${createHash("sha256").update(FILM_FLAG_SCRIPT).digest("base64")}`;
    expect(FILM_FLAG_SHA256).toBe(sha);
    const store = directive(buildCsp("store", { ...PROD, inlineMode: "hash" }), "script-src");
    expect(store).toBe(`script-src 'self' '${sha}' https://checkout.razorpay.com`);
  });
});

// One path per class and the edge cases of each pattern (Review Focus 2).
const PATHS = {
  store: [
    "/",
    "/cart",
    "/checkout",
    "/product/sacuwin-100",
    "/login",
    "/account/prescriptions",
    "/dev/pay/x1",
    "/order/AAR-2611-00042",
    "/no-such-page",
    "/administrator",
    "/mediax",
    "/apix",
    "/_next/image",
    "/_next/static/chunks/a.js",
    "/robots.txt",
  ],
  admin: ["/admin", "/admin/", "/admin/orders", "/admin/orders/AAR-2611-00042"],
  adminViewer: ["/admin-viewer", "/admin-viewer/pdf.html", "/admin-viewer/build/pdf.mjs"],
  api: [
    "/api",
    "/api/health",
    "/api/prescriptions",
    "/api/prescriptions/x1/file/extra",
    "/api/prescriptions/staging/x1",
    "/api/admin/orders",
    "/media/products/a/0123abcd.webp",
    "/API/health",
  ],
  rxFile: [
    "/api/prescriptions/x1/file",
    "/api/prescriptions/65a1b2c3d4123456e5f60718/file",
    "/api/admin/prescriptions/x1/file",
    "/api/prescriptions/x1/file/",
  ],
} as const;
// The static table gives admin no CSP (H16 I2): src/proxy.ts sends the only one, with a nonce.
const CSP_BY_CLASS = { store: STORE, admin: undefined, adminViewer: VIEWER, api: API };

describe("securityHeaderRules", () => {
  const rules = securityHeaderRules({ dev: false, onVercel: false });
  const each = Object.entries(PATHS).flatMap(([cls, ps]) =>
    ps.map((p) => [p, cls as keyof typeof PATHS] as const),
  );

  it.each(each)("%s: one value per key, from one rule (R3)", (path) => {
    for (const [key, values] of headerValues(rules, path))
      expect([key, values.length]).toEqual([key, 1]);
  });

  it.each(each)("%s (%s): the class's merged header set", (path, cls) => {
    const h = Object.fromEntries([...headerValues(rules, path)].map(([k, v]) => [k, v[0]]));
    expect(classify(path)).toBe(cls);
    expect(h["strict-transport-security"]).toBe("max-age=63072000; includeSubDomains");
    expect(h["permissions-policy"]).toBe(
      'camera=(), microphone=(), geolocation=(), usb=(), payment=(self "https://api.razorpay.com")',
    );
    expect(h["cross-origin-opener-policy"]).toBe("same-origin-allow-popups");
    expect(h["x-frame-options"]).toBe(cls === "adminViewer" ? "SAMEORIGIN" : "DENY");
    if (cls === "rxFile") {
      // The route's own headers stay the only ones for these keys.
      for (const key of [
        "content-security-policy",
        "x-content-type-options",
        "referrer-policy",
        "cross-origin-resource-policy",
        "cache-control",
        "access-control-allow-origin",
      ])
        expect(h[key]).toBeUndefined();
      return;
    }
    expect(h["content-security-policy"]).toBe(CSP_BY_CLASS[cls]);
    if (cls !== "admin")
      expect(h["content-security-policy"]).toMatch(/frame-ancestors '(none|self)'/);
    // Never indexed: /admin/** and /api/admin/** (D14). Nothing else is told noindex here.
    const staff = cls === "admin" || path.startsWith("/api/admin/");
    expect(h["x-robots-tag"]).toBe(staff ? "noindex, nofollow" : undefined);
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    const viewerOnly = cls === "adminViewer" ? ["*", "cross-origin"] : [undefined, undefined];
    expect([h["access-control-allow-origin"], h["cross-origin-resource-policy"]]).toEqual(
      viewerOnly,
    );
  });

  it("X-Robots-Tag reaches /admin/orders and /api/admin/me, not the viewer or the storefront", () => {
    for (const path of ["/admin", "/admin/orders", "/api/admin/me", "/api/admin/orders/x1"])
      expect(headerValues(rules, path).get("x-robots-tag")).toEqual(["noindex, nofollow"]);
    for (const path of [
      "/",
      "/admin-viewer/pdf.html",
      "/api/health",
      "/administrator",
      "/api/administrator",
    ])
      expect(headerValues(rules, path).has("x-robots-tag")).toBe(false);
  });

  it("the admin class has no static CSP: the proxy's nonce policy is the only one (H16 I2)", () => {
    // On Vercel a static admin CSP could ship beside the proxy's; the browser would enforce both,
    // and the fallback's nonce-less script-src would stop the admin from hydrating.
    for (const path of ["/admin", "/admin/", "/ADMIN/orders", "/admin/orders/AAR-2611-00042"]) {
      expect(headerValues(rules, path).has("content-security-policy")).toBe(false);
    }
  });

  it("no rule binds a named param, so Next never rewrites a header value", () => {
    // With params, Next passes each value through compileNonPath, which escapes ':' and friends.
    for (const [path] of each)
      for (const { params } of matchingRules(rules, path)) expect(params).toEqual({});
  });

  it("only the document CSPs change with the environment", () => {
    const dev = securityHeaderRules({ dev: true, onVercel: true });
    expect(dev.map((r) => r.source)).toEqual(rules.map((r) => r.source));
    const csp = (rs: typeof rules, p: string) => headerValues(rs, p).get("content-security-policy");
    expect(csp(dev, "/")).toEqual([
      buildCsp("store", { dev: true, onVercel: true, inlineMode: INLINE_MODE }),
    ]);
    expect(csp(dev, "/api/health")).toEqual([API]);
  });

  it("has no X-Powered-By and no preload", () => {
    const all = JSON.stringify(rules);
    expect(all).not.toMatch(/x-powered-by|preload/i);
  });
});
