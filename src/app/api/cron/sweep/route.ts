import { connection } from "next/server";
import { appendAudit } from "@/server/audit";
import { getDeps } from "@/server/deps";
import { partialSweep, sweepRxFiles, type SweepResult } from "@/server/files/sweep";
import { jsonResponse, withErrors } from "@/server/http";
import { assertCronAuth } from "@/server/security/cron-auth";

/** The run starts no new page or delete batch after `SWEEP_RUN_BUDGET_MS` (50 s). */
export const maxDuration = 60;

/**
 * `GET /api/cron/sweep`: Vercel Cron, hourly at minute 23 (`vercel.json`). Server to server, so
 * no Origin check and no session: `assertCronAuth` requires `Authorization: Bearer <CRON_SECRET>`
 * (401 `unauthorized`; 500 `server_misconfigured` when the secret is unset or short). Then one
 * `sweepRxFiles` at a fresh `now`, answered 200 with its counts (`no-store`). A run that deleted
 * anything leaves one `files.sweep` audit row (actor `system`, counts only, `failed`), also when
 * it then failed: that run still answers the error (500). Runs may overlap.
 */
export const GET = withErrors(async (req) => {
  await connection();
  assertCronAuth(req);
  const now = getDeps().now();
  let res;
  try {
    res = await sweepRxFiles(now);
  } catch (e) {
    // Files deleted before the error are gone: audit them, then answer the error as usual.
    const partial = partialSweep(e);
    if (partial) {
      await auditDeletes(partial, now, true).catch((auditErr: unknown) => {
        console.error(
          "rx sweep audit failed",
          auditErr instanceof Error ? auditErr.name : "unknown",
        );
      });
    }
    throw e;
  }
  await auditDeletes(res, now, false);
  return jsonResponse(res);
});

/** One `files.sweep` row (counts only) when the run deleted anything; nothing otherwise. */
async function auditDeletes(res: SweepResult, at: Date, failed: boolean): Promise<void> {
  if (res.staging.deleted + res.final.deleted === 0) return;
  await appendAudit({
    at,
    action: "files.sweep",
    actor: { type: "system" },
    meta: {
      stagingDeleted: res.staging.deleted,
      finalDeleted: res.final.deleted,
      malformed: res.staging.malformed + res.final.malformed,
      failed,
    },
  });
}
