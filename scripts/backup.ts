// Run with: pnpm -s backup <list|verify|restore> (runbook: docs/dev/runbooks/restore-from-backup.md).
// Prints names, times, counts and sizes, never a document; exits 1 with the error code.
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { BackupError } from "../src/server/backup/archive.ts";
import { restoreArchive, verifyArchive } from "../src/server/backup/backup.ts";
import { createBackupStore, type BackupStore } from "../src/server/backup/store.ts";
import { closeMongo, getMongoClient } from "../src/server/db/client.ts";
import { ensureIndexes } from "../src/server/db/indexes.ts";
import "../src/server/db/register-all.ts";
import { getBackupKey, getEnv } from "../src/server/env.ts";

const USAGE = `usage:
  pnpm -s backup list
  pnpm -s backup verify  --at <latest|time> | --file <path>
  pnpm -s backup restore --at <latest|time> | --file <path>  --to <database> [--replace] [--confirm-production]
--at picks the newest archive at or before that time (as list prints it). verify and restore need
BACKUP_KEY; without --file, BACKUP_BLOB_READ_WRITE_TOKEN (the backup store's own token). restore writes into --to on
MONGODB_URI's cluster, then creates its indexes; it refuses a database holding data unless
--replace (which empties the backed-up collections first), and aarvion_prod unless
--confirm-production.`;

class Fail extends Error {}
const fail = (code: string): never => {
  throw new Fail(code);
};

const mb = (n: number) => `${(n / 1_048_576).toFixed(2)} MB`;

async function pick(store: BackupStore, at: string | undefined) {
  const items = await store.list();
  if (at === undefined) fail("bad_usage");
  const t = at === "latest" ? Infinity : Date.parse(at!);
  if (Number.isNaN(t)) fail("bad_time");
  const item = items.filter((i) => i.at.getTime() <= t).at(-1);
  if (!item) fail("no_backup_at_or_before");
  console.error(`archive: ${item!.key} (${item!.at.toISOString()}, ${mb(item!.size)})`);
  return (await store.get(item!.key)) ?? fail("not_found");
}

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  const { values } = parseArgs({
    args: rest,
    options: {
      at: { type: "string" },
      file: { type: "string" },
      to: { type: "string" },
      replace: { type: "boolean" },
      "confirm-production": { type: "boolean" },
    },
    strict: true,
  });
  if (command !== "list" && command !== "verify" && command !== "restore") fail("bad_usage");
  const store = values.file ? null : ((await createBackupStore(getEnv())) ?? fail("no_store"));
  if (command === "list") {
    const items = await store!.list();
    for (const i of items) console.log(`${i.at.toISOString()}  ${mb(i.size)}  ${i.key}`);
    console.error(`${items.length} archive(s)`);
    return;
  }
  const key = getBackupKey() ?? fail("backup_key_required");
  const file = values.file ? await readFile(values.file) : await pick(store!, values.at);
  if (command === "verify") {
    const h = await verifyArchive(key, file);
    console.log(`ok: ${h.createdAt} ${h.database} ${h.consistency}`);
    for (const [c, n] of Object.entries(h.counts)) console.log(`  ${c}: ${n}`);
    return;
  }
  if (!values.to || !/^[A-Za-z0-9_-]{1,63}$/.test(values.to)) fail("bad_usage");
  console.error(`target database: ${values.to}`);
  const target = (await getMongoClient()).db(values.to);
  const { replace, "confirm-production": confirmProduction } = values;
  const h = await restoreArchive({ key, file, target, replace, confirmProduction });
  await ensureIndexes(target);
  const total = Object.values(h.counts).reduce((a, b) => a + b, 0);
  console.log(`restored ${total} documents from ${h.createdAt} into ${values.to}`);
  console.error(`note: accounts erased after ${h.createdAt} are back in this copy (runbook, step 6)`);
}

const argv = process.argv.slice(2);
main(argv[0] === "--" ? argv.slice(1) : argv)
  .catch((err: unknown) => {
    const e = err instanceof Error ? (err as Error & { code?: unknown; codeName?: unknown }) : null;
    const usage = String(e?.code ?? "").startsWith("ERR_PARSE_ARGS");
    if (err instanceof Fail || err instanceof BackupError || usage) {
      const code = usage ? "bad_usage" : e!.message;
      console.error(code === "bad_usage" ? `${code}\n${USAGE}` : code);
      process.exitCode = 1;
      return;
    }
    // The error name and code name only: a driver message can quote a filter or a document.
    console.error(e ? `${e.name}${e.codeName ? ` ${String(e.codeName)}` : ""}` : "error");
    process.exitCode = 2;
  })
  .finally(() => closeMongo());
