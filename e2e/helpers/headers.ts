import { type APIResponse, expect } from "@playwright/test";
import { INLINE_MODE, type RouteClass, buildCsp } from "../../src/config/security-headers";

/**
 * The expected security headers per route class (H1/H2), shared by `headers.spec.ts` and the specs
 * that check a route whose path is only known at run time (`checkout.spec.ts`: `/dev/pay/<id>`).
 */

/** Headers a class carries on top of the common set, and a CSP other than the class's own. */
export type HeaderRow = { extra?: Record<string, string>; csp?: string | RegExp };

const RX_FILE_CSP = "sandbox; default-src 'none'; img-src 'self'";

/** Every header a response of class `cls` must carry exactly once, with its value. */
function expectedHeaders(cls: RouteClass, extra: HeaderRow["extra"] = {}): Record<string, string> {
  const common = {
    "strict-transport-security": "max-age=63072000; includeSubDomains",
    "permissions-policy":
      'camera=(), microphone=(), geolocation=(), usb=(), payment=(self "https://api.razorpay.com")',
    "cross-origin-opener-policy": "same-origin-allow-popups",
    "x-frame-options": cls === "adminViewer" ? "SAMEORIGIN" : "DENY",
  };
  if (cls === "rxFile") {
    // The route's own set (rx-file route) plus the common ones the config adds (R3).
    return {
      ...common,
      "content-security-policy": RX_FILE_CSP,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    };
  }
  return {
    ...common,
    // `next start` is a production build outside Vercel: no 'unsafe-eval', no upgrade-insecure-requests.
    "content-security-policy": buildCsp(cls, {
      dev: false,
      onVercel: false,
      inlineMode: INLINE_MODE,
    }),
    "referrer-policy": "strict-origin-when-cross-origin",
    "x-content-type-options": "nosniff",
    ...extra,
  };
}

export function expectHeaderSet(res: APIResponse, cls: RouteClass, row: HeaderRow = {}) {
  const sent = res.headersArray().map((h) => h.name.toLowerCase());
  for (const [key, value] of Object.entries({
    ...expectedHeaders(cls, row.extra),
    ...(row.csp && { "content-security-policy": row.csp }),
  })) {
    expect(
      sent.filter((k) => k === key),
      `${key} appears once`,
    ).toHaveLength(1);
    if (value instanceof RegExp) expect(res.headers()[key], key).toMatch(value);
    else expect(res.headers()[key], key).toBe(value);
  }
  expect(sent, "x-powered-by").not.toContain("x-powered-by");
}
