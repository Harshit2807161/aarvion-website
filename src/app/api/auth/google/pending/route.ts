import { connection } from "next/server";
import { readToken } from "@/server/auth/cookie";
import { GOOGLE_PENDING_COOKIE } from "@/server/auth/google-flow";
import { googleSignInOffered } from "@/server/auth/google-config";
import { peekPending } from "@/server/auth/google-pending";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, withErrors } from "@/server/http";

/**
 * What the sign-in page shows after Google: the address and name this browser's own attempt
 * brought back, and whether our email code must prove the address first. Null when it has expired.
 */
export const GET = withErrors(async (req) => {
  await connection();
  if (!googleSignInOffered()) throw new HttpError(404, "not_found");
  const token = readToken(req, GOOGLE_PENDING_COOKIE);
  const p = token && (await peekPending(token, getDeps().now()));
  return jsonResponse({
    pending: p ? { email: p.email, name: p.name, needsCode: !p.trusted } : null,
  });
});
