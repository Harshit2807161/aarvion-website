import { connection } from "next/server";
import { withAccountUser } from "@/server/account/respond";
import { appendAudit } from "@/server/audit";
import { HttpError, withErrors } from "@/server/http";
import { buildExport } from "@/server/privacy/export";
import { istDay } from "@/server/prescriptions/validity";
import { hitRateLimit } from "@/server/security/rate-limit";

const EXPORT_LIMIT = { limit: 5, windowMs: 24 * 3_600_000 } as const;

/**
 * `GET /api/account/privacy/export`: the caller's own data as a JSON download (DPDP right of
 * access; `PersonalExport`). 200 with `Content-Disposition: attachment` and `private, no-store`;
 * 401; 403 `cross_site` (`Sec-Fetch-Site: cross-site`, before the limit); 409 `export_too_large` (over 5,000 of a kind); 429 (`privacy:export:<userIdHex>`, 5 per 24 h, with `Retry-After`). Fails closed: the
 * `privacy.export` audit row (counts only) is written before the body is sent, and a failed write
 * answers 500 with no data. The body is personal data and is never logged.
 */
export const GET = withErrors(async (req) => {
  await connection();
  return withAccountUser(
    req,
    { mutation: false, limited: false },
    async ({ auth, now, headers }) => {
      // A cross-site navigation carries the Lax cookie: refuse it before it spends a daily export.
      if (req.headers.get("sec-fetch-site") === "cross-site")
        throw new HttpError(403, "cross_site");
      const userId = auth.user._id;
      const hit = await hitRateLimit({
        key: `privacy:export:${userId.toHexString()}`,
        ...EXPORT_LIMIT,
        now,
      });
      if (!hit.allowed) throw new HttpError(429, "rate_limited", hit.retryAfterSec);
      const data = await buildExport(userId, now);
      await appendAudit({
        at: now,
        action: "privacy.export",
        actor: { type: "user", userId, role: auth.user.role },
        target: { type: "user", id: userId.toHexString() },
        meta: {
          orders: data.orders.length,
          prescriptions: data.prescriptions.length,
          addresses: data.addresses.length,
        },
      });
      headers.set("Content-Type", "application/json; charset=utf-8");
      headers.set("Content-Disposition", `attachment; filename="aarvion-data-${istDay(now)}.json"`);
      headers.set("Cache-Control", "private, no-store");
      return new Response(JSON.stringify(data, null, 2), { status: 200, headers });
    },
  );
});
