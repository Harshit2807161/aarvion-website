import { connection } from "next/server";
import { appendAudit } from "@/server/audit";
import { getDeps } from "@/server/deps";
import { sweepRxFiles } from "@/server/files/sweep";
import { jsonResponse, withErrors } from "@/server/http";
import { assertCronAuth } from "@/server/security/cron-auth";

/** The run starts no new page or delete batch after `SWEEP_RUN_BUDGET_MS` (50 s). */
export const maxDuration = 60;

/**
 * `GET /api/cron/sweep`: Vercel Cron, hourly at minute 23 (`vercel.json`). Server to server, so
 * no Origin check and no session: `assertCronAuth` requires `Authorization: Bearer <CRON_SECRET>`
 * (401 `unauthorized`; 500 `server_misconfigured` when the secret is unset or short). Then one
 * `sweepRxFiles` at a fresh `now`, answered 200 with its counts (`no-store`). A run that deleted
 * anything leaves one `files.sweep` audit row (actor `system`, counts only). Runs may overlap.
 */
export const GET = withErrors(async (req) => {
  await connection();
  assertCronAuth(req);
  const now = getDeps().now();
  const res = await sweepRxFiles(now);
  if (res.staging.deleted + res.final.deleted > 0) {
    await appendAudit({
      at: now,
      action: "files.sweep",
      actor: { type: "system" },
      meta: {
        stagingDeleted: res.staging.deleted,
        finalDeleted: res.final.deleted,
        malformed: res.staging.malformed + res.final.malformed,
      },
    });
  }
  return jsonResponse(res);
});
