import { connection } from "next/server";
import { getDeps } from "@/server/deps";
import { jsonResponse, withErrors } from "@/server/http";
import { sendDueNotifications } from "@/server/notifications/send";
import { assertCronAuth } from "@/server/security/cron-auth";

/** Above the sender's 45 s claim budget plus one 10 s provider timeout (ruled). */
export const maxDuration = 60;

/**
 * `GET /api/cron/notify`: Vercel Cron, every minute (`vercel.json`, `* * * * *`; needs Pro).
 * Server to server, so no Origin check and no session: `assertCronAuth` requires
 * `Authorization: Bearer <CRON_SECRET>` (401 `unauthorized`; 500 `server_misconfigured` when the
 * secret is unset or short). Then one `sendDueNotifications` run at a fresh `now`, answered 200
 * with its counts only (`no-store`). Runs may overlap: every claim and settle is conditional.
 */
export const GET = withErrors(async (req) => {
  await connection();
  assertCronAuth(req);
  return jsonResponse(await sendDueNotifications({ now: getDeps().now() }));
});
