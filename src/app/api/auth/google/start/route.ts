import { connection } from "next/server";
import { startGoogle } from "@/server/auth/google";
import { GOOGLE_FLOW_COOKIE, shortCookie } from "@/server/auth/google-flow";
import { googleSignInOffered } from "@/server/auth/google-config";
import { getDeps } from "@/server/deps";
import { HttpError, withErrors } from "@/server/http";

/**
 * "Continue with Google": remembers the attempt in a short cookie and sends the browser to Google.
 * A GET, because the store's CSP `form-action 'self'` stops a form that ends on another host. It
 * changes nothing here: only the callback, with this browser's cookie, can sign anyone in.
 */
export const GET = withErrors(async (req) => {
  await connection();
  if (!googleSignInOffered()) throw new HttpError(404, "not_found");
  const { url, sealed } = startGoogle(new URL(req.url).searchParams.get("next"), getDeps().now());
  return new Response(null, {
    status: 303,
    headers: {
      Location: url,
      "Cache-Control": "no-store",
      "Set-Cookie": shortCookie(GOOGLE_FLOW_COOKIE, sealed),
    },
  });
});
