import { createHash, timingSafeEqual } from "node:crypto";
import { getCronSecret } from "../env.ts";
import { HttpError } from "../http.ts";

const digest = (s: string): Buffer => createHash("sha256").update(s, "utf8").digest();

/**
 * Authenticates a cron request (server to server, so no Origin check and no session): the
 * `Authorization` header must be exactly `Bearer <CRON_SECRET>`, which Vercel Cron sends. Both
 * sides are hashed to SHA-256 before `timingSafeEqual`, so neither the secret's bytes nor its
 * length leak through timing. A missing or short secret throws `EnvError` (`withErrors` answers
 * 500 `server_misconfigured`), so an unconfigured scope never runs the cron; any other header is
 * 401 `unauthorized`. Neither the header nor the secret is logged.
 */
export function assertCronAuth(req: Request): void {
  const expected = digest(`Bearer ${getCronSecret()}`);
  const given = digest(req.headers.get("authorization") ?? "");
  if (!timingSafeEqual(given, expected)) throw new HttpError(401, "unauthorized");
}
