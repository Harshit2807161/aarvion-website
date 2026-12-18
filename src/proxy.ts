import { NextResponse, type NextRequest } from "next/server";
import { buildCsp, INLINE_MODE } from "@/config/security-headers";
import { isMockForbidden } from "@/server/providers/guard";

/**
 * Two jobs, each on its own paths (the matcher).
 *
 * Dev-only pages and tools live under /dev/*. Wherever mocks are forbidden (production, or a
 * production database) they must answer a real HTTP 404 before anything renders. A page that
 * calls requireDevRoute() cannot do that under Cache Components: the shell streams first, so
 * the notFound() lands on an already-sent 200. Deciding here, ahead of rendering, fixes the
 * status; requireDevRoute() stays in each page and route as a second guard.
 *
 * /admin/*: the document CSP with a fresh nonce and 'strict-dynamic' (D14). Next reads the nonce
 * from the CSP on the request and stamps it on every script it renders, so the CSP goes on the
 * request as well as the response. The policy itself is built in src/config/security-headers.ts.
 */
export function proxy(req: NextRequest): NextResponse {
  if (isAdminPath(req.nextUrl.pathname)) return withAdminCsp(req);
  if (isMockForbidden())
    return new NextResponse("Not found", {
      status: 404,
      headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
    });
  return NextResponse.next();
}

/**
 * Decided on the path as the router sees it: percent-decoded once, repeated slashes collapsed,
 * case-insensitive, so /ADMIN, /%61dmin and //admin cannot dodge the nonce policy (H16 I2: the
 * header table sets no static admin CSP, so a missed admin path would have none).
 */
export function isAdminPath(path: string): boolean {
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // A malformed escape is not a route Next serves; judge the raw path.
  }
  return /^\/admin(?:\/|$)/i.test(decoded.replace(/\/{2,}/g, "/"));
}

function withAdminCsp(req: NextRequest): NextResponse {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = buildCsp("admin", {
    dev: process.env.NODE_ENV === "development",
    onVercel: Boolean(process.env.VERCEL_ENV),
    inlineMode: INLINE_MODE,
    nonce,
  });
  const headers = new Headers(req.headers);
  headers.set("Content-Security-Policy", csp);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set("Content-Security-Policy", csp);
  return res;
}

// Next's matcher is case-sensitive and sees the raw path, so the admin entry spells out every case
// and percent-encoding of each letter, and leading repeated slashes: with no static admin CSP in
// the header table (H16 I2), no spelling of /admin may skip the proxy. `isAdminPath` decides.
export const config = {
  matcher: [
    "/dev/:path*",
    "/(/*(?:[aA]|%[46]1)(?:[dD]|%[46]4)(?:[mM]|%[46][dD])(?:[iI]|%[46]9)(?:[nN]|%[46][eE])(?:/.*)?)",
  ],
};
