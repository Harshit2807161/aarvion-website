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

// Case-insensitive like Next's own route matching, so /ADMIN cannot dodge the nonce policy.
const isAdminPath = (path: string) => /^\/admin(?:\/|$)/i.test(path);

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

// Next's matcher is case-sensitive, so the admin entry spells out every case: with no static admin
// CSP in the header table (H16 I2), /ADMIN must get the nonce policy too, never no CSP at all.
export const config = { matcher: ["/dev/:path*", "/([aA][dD][mM][iI][nN](?:/.*)?)"] };
