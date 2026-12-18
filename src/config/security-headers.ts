/**
 * The site's security headers: one table, served statically by `next.config.ts` `headers()`
 * (no nonces on the storefront, so product pages stay static on the CDN). A route that no
 * class names gets the strict default: the store CSP for pages, the API policy under `/api`.
 *
 * The one exception is the admin document CSP (D14): it carries a per-request nonce and
 * 'strict-dynamic', so `src/proxy.ts` sets it (built here by `buildCsp("admin", { nonce })`) and
 * the static table carries only the nonce-less fallback. Admin pages render per request (`instant =
 * false` plus `connection()` in `(admin)/layout.tsx`), since Next applies a nonce only while
 * rendering a request.
 *
 * Adding to it (D14's X-Robots-Tag, D16's viewer, a new third-party host): edit this file and its
 * tests only. A new host in any CSP needs a ruling naming the feature (docs/decisions/rulings.md).
 * No two rules may set the same key on one path (R3, pinned by security-headers.test.ts), since
 * Next would silently let the later one win.
 *
 * Imports nothing: next.config.ts loads it at build time.
 */

export type RouteClass = "store" | "admin" | "adminViewer" | "rxFile" | "api";
export type InlineMode = "unsafe-inline" | "hash";
type CspOpts = { dev: boolean; onVercel: boolean; inlineMode: InlineMode; nonce?: string };
export type HeaderRule = { source: string; headers: { key: string; value: string }[] };

/**
 * Set by the H1 spike (#370): with `script-src 'self' 'sha256-<film flag>'` and no
 * 'unsafe-inline', Next 16.4's inline RSC bootstrap (`self.__next_f.push(…)`, different on every
 * page) is blocked and the page never hydrates, so documents keep 'unsafe-inline'.
 */
export const INLINE_MODE: InlineMode = "unsafe-inline";

/** `sha256-` of FILM_FLAG_SCRIPT (src/components/film/film-root.tsx); the test recomputes it. */
export const FILM_FLAG_SHA256 = "sha256-7IkNBrrwis8TnKqwK9APPYUV2oJj8t/dsE8jWNZtLBM=";

const RAZORPAY_SCRIPT = "https://checkout.razorpay.com"; // Checkout.js (O ruling)
const RAZORPAY_FRAME = "https://api.razorpay.com"; // its payment frame (O ruling)
const BLOB_UPLOAD = "https://vercel.com/api/blob/"; // @vercel/blob 2.9 client upload (KR8 M8)

/** D16's ruling for the pdf.js frame, verbatim. */
const VIEWER_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src blob: data:; font-src 'self' data:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";
const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

/** A document CSP: store (every customer page) or admin (its strict subset). */
function documentCsp(
  cls: "store" | "admin",
  { dev, onVercel, inlineMode, nonce }: CspOpts,
): string {
  const store = cls === "store";
  // Admin: only scripts carrying this request's nonce run, and what they load ('strict-dynamic').
  // 'self' stays for browsers without strict-dynamic; it is ignored by those that have it.
  const inline = inlineMode === "hash" ? `'${FILM_FLAG_SHA256}'` : "'unsafe-inline'";
  const script = store
    ? ["'self'", inline, dev && "'unsafe-eval'", RAZORPAY_SCRIPT]
    : nonce
      ? ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", dev && "'unsafe-eval'"]
      : // Without a nonce no inline script runs. Not served: the header table gives admin no
        // static CSP (H16 I2); src/proxy.ts always passes a nonce.
        ["'self'", dev && "'unsafe-eval'"];
  const connect = ["'self'", store && BLOB_UPLOAD, dev && "ws:"];
  const frame = ["'self'", store && RAZORPAY_FRAME];
  const list = (xs: (string | false)[]) => xs.filter(Boolean).join(" ");
  return [
    "default-src 'self'",
    `script-src ${list(script)}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src ${list(connect)}`,
    `frame-src ${list(frame)}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "manifest-src 'self'",
    ...(onVercel ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

export function buildCsp(cls: Exclude<RouteClass, "rxFile">, opts: CspOpts): string {
  if (cls === "adminViewer") return VIEWER_CSP;
  if (cls === "api") return API_CSP;
  return documentCsp(cls, opts);
}

/*
 * Path sources, in Next's path-to-regexp syntax. Only unnamed groups: with a named param Next
 * runs every header value through compileNonPath, which escapes ':' and friends. Next matches
 * them case-insensitively, with an optional trailing slash; `classify` mirrors both, and
 * security-headers.test.ts runs every source through Next's own matcher.
 */
/** The two prescription file routes; they set their own CSP, nosniff, Referrer-Policy and CORP. */
const RX_FILE = "api/(?:admin/)?prescriptions/[^/]+/file/?$";
const SOURCE = {
  all: "/(.*)",
  notViewer: "/((?!admin-viewer(?:/|$)).*)",
  notRxFile: `/((?!${RX_FILE}).*)`,
  // Everything outside /api, /admin, /admin-viewer and /media, including /_next/* and 404s.
  store: "/((?!(?:api|admin|admin-viewer|media)(?:/|$)).*)",
  // The never-indexed surfaces (not /admin-viewer, which is only ever framed).
  admin: "/admin(/.*)?",
  apiAdmin: "/api/admin(/.*)?",
  adminViewer: "/admin-viewer(/.*)?",
  // /api (but the file routes) and /media: never a document.
  api: `/((?!${RX_FILE})(?:api|media)(?:/.*)?)`,
} as const;

const h = (key: string, value: string) => ({ key, value });

export function securityHeaderRules(opts: { dev: boolean; onVercel: boolean }): HeaderRule[] {
  const csp = (cls: Exclude<RouteClass, "rxFile">) =>
    h("Content-Security-Policy", buildCsp(cls, { ...opts, inlineMode: INLINE_MODE }));
  return [
    // (1) Every response, the file routes included (R3): they set none of these.
    {
      source: SOURCE.all,
      headers: [
        h("Strict-Transport-Security", "max-age=63072000; includeSubDomains"), // no preload (G1)
        h(
          "Permissions-Policy",
          'camera=(), microphone=(), geolocation=(), usb=(), payment=(self "https://api.razorpay.com")',
        ),
        h("Cross-Origin-Opener-Policy", "same-origin-allow-popups"), // Razorpay's UPI popups
      ],
    },
    // (2) No framing anywhere but the pdf.js frame, which sets SAMEORIGIN in (6).
    { source: SOURCE.notViewer, headers: [h("X-Frame-Options", "DENY")] },
    // (3) The file routes keep their own nosniff and `no-referrer`.
    {
      source: SOURCE.notRxFile,
      headers: [
        h("X-Content-Type-Options", "nosniff"),
        h("Referrer-Policy", "strict-origin-when-cross-origin"),
      ],
    },
    // (4)–(7) Exactly one CSP per class; none on the file routes. Admin has no static CSP
    // (H16 I2): src/proxy.ts sets the nonce policy on every /admin path in any letter case, and on
    // Vercel a static one could ship beside it, which the browser would enforce too, stopping the
    // admin from hydrating. Never indexed (D14).
    { source: SOURCE.store, headers: [csp("store")] },
    { source: SOURCE.admin, headers: [h("X-Robots-Tag", "noindex, nofollow")] },
    { source: SOURCE.apiAdmin, headers: [h("X-Robots-Tag", "noindex, nofollow")] },
    {
      source: SOURCE.adminViewer,
      headers: [
        csp("adminViewer"),
        h("X-Frame-Options", "SAMEORIGIN"),
        h("Access-Control-Allow-Origin", "*"),
        h("Cross-Origin-Resource-Policy", "cross-origin"),
      ],
    },
    { source: SOURCE.api, headers: [csp("api")] },
  ];
}

const RX_FILE_PATH = new RegExp(`^/${RX_FILE}`, "i");
const under = (prefix: string, path: string) => new RegExp(`^/${prefix}(?:/|$)`, "i").test(path);

/** The class whose headers `path` gets (for tests and H5's smoke); mirrors SOURCE. */
export function classify(path: string): RouteClass {
  if (RX_FILE_PATH.test(path)) return "rxFile";
  if (under("api", path) || under("media", path)) return "api";
  if (under("admin-viewer", path)) return "adminViewer";
  if (under("admin", path)) return "admin";
  return "store";
}
