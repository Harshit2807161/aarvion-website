import { connection } from "next/server";
import { getDeps } from "@/server/deps";
import { jsonResponse, withErrors } from "@/server/http";
import { reconcile } from "@/server/orders/reconcile";
import { assertCronAuth } from "@/server/security/cron-auth";

/** Six steps of `STEP_BUDGET_MS` (9 s) each fit inside it (ruled). */
export const maxDuration = 60;

/**
 * `GET /api/cron/reconcile`: Vercel Cron, every 10 minutes (`vercel.json`). Server to server, so
 * no Origin check and no session: `assertCronAuth` requires `Authorization: Bearer <CRON_SECRET>`
 * (401 `unauthorized`; 500 `server_misconfigured` when the secret is unset or short). Then one
 * `reconcile` run at a fresh `now`, answered 200 with its counts (`no-store`). Runs may overlap
 * (a slow run, a manual call): every step is a conditional write, so nothing applies twice.
 */
export const GET = withErrors(async (req) => {
  await connection();
  assertCronAuth(req);
  return jsonResponse(await reconcile(getDeps().now()));
});
