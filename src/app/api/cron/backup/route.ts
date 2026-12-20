import { connection } from "next/server";
import { runBackup } from "@/server/backup/backup";
import { createBackupStore } from "@/server/backup/store";
import { getDb, getMongoClient } from "@/server/db/client";
import { getDeps } from "@/server/deps";
import { getBackupKey, getEnv } from "@/server/env";
import { jsonResponse, withErrors } from "@/server/http";
import { log } from "@/server/log";
import { assertCronAuth } from "@/server/security/cron-auth";

/** A few thousand orders export in seconds; the allowance is for growth (and Mongo's 5-minute snapshot window). */
export const maxDuration = 120;

/**
 * `GET /api/cron/backup`: Vercel Cron, hourly at minute 7 (`vercel.json`), `assertCronAuth` like
 * every cron. Without `BACKUP_KEY`, or off production without BACKUP_BLOB_READ_WRITE_TOKEN, it
 * logs `backup skipped` and does nothing (a malformed key is
 * 500 `server_misconfigured`); otherwise `runBackup`, answering its counts (`no-store`). Runs
 * may overlap: each writes its own archive.
 */
export const GET = withErrors(async (req) => {
  await connection();
  assertCronAuth(req);
  const key = getBackupKey();
  const store = key && (await createBackupStore(getEnv()));
  if (!key || !store) {
    const reason = key ? "no_store" : "no_key";
    log.warn("backup skipped", { reason });
    return jsonResponse({ skipped: reason });
  }
  const run = await runBackup({
    client: await getMongoClient(),
    db: await getDb(),
    key,
    store,
    now: getDeps().now(),
  });
  return jsonResponse(run);
});
