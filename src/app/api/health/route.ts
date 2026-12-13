import { connection } from "next/server";
import pkg from "../../../../package.json";
import { getDb } from "@/server/db/client";
import { EnvError, getEnv } from "@/server/env";
import { log } from "@/server/log";
import { isMockForbidden } from "@/server/providers/guard";

const PING_CAP_MS = 3500;

/**
 * True when the database answers a ping within `PING_CAP_MS`. A timeout is logged, and a ping
 * that fails after it is logged by error name too (the driver's messages can embed connection
 * details, so never a message).
 */
async function pingDb(): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  try {
    const ping = (async () => {
      const db = await getDb();
      await db.command({ ping: 1 });
      return true;
    })();
    ping.catch((err: unknown) => {
      if (timedOut) log.error("health: db ping failed", err, { afterTimeout: true });
    });
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        log.warn("health: db ping timed out", { timeoutMs: PING_CAP_MS });
        resolve(false);
      }, PING_CAP_MS);
    });
    return await Promise.race([ping, timeout]);
  } catch (err) {
    log.error("health: db ping failed", err);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function GET() {
  await connection();
  const version = pkg.version;
  let uri: string | undefined;
  let productionLike: boolean;
  try {
    uri = getEnv().MONGODB_URI;
    // "Production-like" reuses the mock guard: VERCEL_ENV=production, or a production build
    // without ALLOW_MOCKS_IN_PROD_BUILD. The e2e build sets that flag, so it counts as
    // non-production here and keeps the db-less smoke test green.
    productionLike = isMockForbidden();
  } catch (err) {
    // `log` keeps an EnvError's message (key names only, scrubbed) as `detail`; else the name.
    if (err instanceof EnvError) log.error("health: invalid environment", err);
    else log.error("health: unexpected error", err);
    return Response.json({ status: "error", version, db: "misconfigured" }, { status: 503 });
  }
  if (!uri) {
    if (productionLike) {
      return Response.json({ status: "error", version, db: "unconfigured" }, { status: 503 });
    }
    return Response.json({ status: "ok", version, db: "skipped" });
  }
  if (await pingDb()) {
    return Response.json({ status: "ok", version, db: "ok" });
  }
  return Response.json({ status: "degraded", version, db: "down" }, { status: 503 });
}
