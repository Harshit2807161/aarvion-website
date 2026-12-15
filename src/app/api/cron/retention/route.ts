import { connection } from "next/server";
import { getDeps } from "@/server/deps";
import { jsonResponse, withErrors } from "@/server/http";
import { runRetention } from "@/server/privacy/retention";
import { assertCronAuth } from "@/server/security/cron-auth";

/** `runRetention` starts no new prescription after 50 s (`budgetMs`). */
export const maxDuration = 60;

/**
 * `GET /api/cron/retention`: Vercel Cron, daily at 02:41 UTC (08:11 IST) (`vercel.json`). Server to server,
 * so no Origin check and no session: `assertCronAuth` requires `Authorization: Bearer
 * <CRON_SECRET>` (401 `unauthorized`; 500 `server_misconfigured` when the secret is unset or
 * short). Then one `runRetention` at a fresh `now`, answered 200 with its counts (`no-store`). A
 * run that deleted anything leaves one `retention.run` audit row (counts only). Runs may overlap:
 * each delete is conditional, so a record is deleted once.
 */
export const GET = withErrors(async (req) => {
  await connection();
  assertCronAuth(req);
  return jsonResponse(await runRetention(getDeps().now(), { budgetMs: 50_000 }));
});
