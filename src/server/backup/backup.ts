import { createHash } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import { BSON, MongoServerError } from "mongodb";
import type { ClientSession, Db, Document, MongoClient } from "mongodb";
import { log } from "../log.ts";
import { PRODUCTION_DB_NAME } from "../providers/guard.ts";
import { BACKUP_RETENTION_DAYS } from "../privacy/inventory.ts";
import { BackupError, decryptArchive, encryptArchive, type BackupHeader } from "./archive.ts";
import { backupKeyFor, type BackupStore } from "./store.ts";

/** What the hourly backup copies. Every inventory collection is here or in NOT_BACKED_UP (test). */
export const BACKUP_COLLECTIONS = [
  "orders",
  "prescriptions",
  "users",
  "carts",
  "notifications",
  "privacy_requests",
  "enquiries",
  "counters",
  "audit_logs",
  "products",
  "categories",
  "catalogue_migrations",
  "webhook_events",
  "staff_fence",
] as const;

/** Left out on purpose, and why (docs/dev/runbooks/restore-from-backup.md). */
export const NOT_BACKED_UP: Record<string, string> = {
  sessions: "a restore must not revive signed-out sessions; customers sign in again",
  otp_challenges: "live for 5 minutes",
  rate_limits: "counters that end within a day",
  rx_staging: "unfinished uploads, gone within 2 hours",
  google_signins: "unfinished Google sign-ins, gone within 10 minutes",
  sweep_state: "the file sweep's bookmark; it starts again from the front",
  dev_outbox: "development and Preview only",
  dev_fake_gateway: "development and Preview only",
};

// An hour less than the promise: the next hourly run deletes it before it is 7 days old.
const RETENTION_MS = BACKUP_RETENTION_DAYS * 86_400_000 - 3_600_000;
const INSERT_BATCH = 500;
/**
 * The archive is built in memory (compressed body, then encrypted chunk by chunk). Past these
 * sizes a run warns `backup large`: switch to a streamed upload before the database gets there
 * (handoff). A function has 2 GB; raw EJSON compresses about 10 to 20 times.
 */
export const RAW_WARN_BYTES = 50 * 1_048_576;
export const ARCHIVE_WARN_BYTES = 10 * 1_048_576;
/**
 * A snapshot attempt that fails after this long is not retried without one: a second full export
 * could pass the route's 120 s. The usual refusal (no snapshot support) comes from the first read,
 * so the retry then costs one export; a late failure is left to the next hourly run.
 */
export const RETRY_BUDGET_MS = 30_000;
// Keep BSON's own number types (int32, int64, double) so the archive restores them unchanged.
const { EJSON } = BSON;
const EXACT = { promoteValues: false, promoteLongs: false } as const;

/** Streams every backed-up collection into gzip chunks, hashing and counting on the way. */
async function exportBody(db: Db, session: ClientSession | undefined) {
  const counts: Record<string, number> = {};
  const hash = createHash("sha256");
  const body: Buffer[] = [];
  let rawBytes = 0;
  async function* docLines() {
    for (const c of BACKUP_COLLECTIONS) {
      let n = 0;
      for await (const d of db.collection(c).find({}, { session, batchSize: 1000, ...EXACT })) {
        const line = `${EJSON.stringify({ c, d }, { relaxed: false })}\n`;
        hash.update(line);
        rawBytes += Buffer.byteLength(line);
        n++;
        yield line;
      }
      counts[c] = n;
    }
  }
  const sink = new Writable({
    write(chunk: Buffer, _enc, done) {
      body.push(chunk);
      done();
    },
  });
  await pipeline(Readable.from(docLines()), createGzip({ level: 6 }), sink);
  return { counts, sha256: hash.digest("hex"), body, rawBytes };
}

/**
 * One snapshot session (read concern `snapshot`); on a server refusal within `RETRY_BUDGET_MS`,
 * per-collection reads.
 */
export async function exportDatabase(client: MongoClient, db: Db, budgetMs = RETRY_BUDGET_MS) {
  const started = performance.now();
  const session = client.startSession({ snapshot: true });
  try {
    return { consistency: "snapshot" as const, ...(await exportBody(db, session)) };
  } catch (err) {
    if (!(err instanceof MongoServerError)) throw err;
    const ms = Math.round(performance.now() - started);
    log.warn("backup snapshot unavailable", { code: err.code ?? null, ms });
    if (ms > budgetMs) throw err;
  } finally {
    await session.endSession();
  }
  return { consistency: "per_collection" as const, ...(await exportBody(db, undefined)) };
}

type RunOpts = { client: MongoClient; db: Db; key: Buffer; store: BackupStore; now: Date };

/** The cron's run: export, encrypt, store, and only then prune. Logs counts, sizes and times. */
export async function runBackup(opts: RunOpts) {
  const started = performance.now(); // a duration, not a wall-clock time
  const { consistency, counts, sha256, body, rawBytes } = await exportDatabase(
    opts.client,
    opts.db,
  );
  const header: BackupHeader = {
    format: 1,
    createdAt: opts.now.toISOString(),
    database: opts.db.databaseName,
    consistency,
    counts,
    sha256,
  };
  const chunks = encryptArchive(opts.key, header, body);
  const bytes = chunks.reduce((n, c) => n + c.length, 0);
  if (rawBytes > RAW_WARN_BYTES || bytes > ARCHIVE_WARN_BYTES) {
    log.warn("backup large", { rawBytes, bytes });
  }
  await opts.store.put(backupKeyFor(opts.now), chunks);
  const { pruned, pruneFailed } = await pruneBackups(opts.store, opts.now);
  const documents = Object.values(counts).reduce((a, b) => a + b, 0);
  const run = {
    documents,
    bytes,
    ms: Math.round(performance.now() - started),
    consistency,
    pruned,
    pruneFailed,
  };
  log.info("backup stored", run);
  return run;
}

/** Deletes every archive older than BACKUP_RETENTION_DAYS before `now`; never throws. */
export async function pruneBackups(store: BackupStore, now: Date) {
  let pruned = 0;
  let pruneFailed = 0;
  try {
    for (const item of await store.list()) {
      if (now.getTime() - item.at.getTime() <= RETENTION_MS) continue;
      try {
        await store.delete(item.key);
        pruned++;
      } catch (err) {
        pruneFailed++;
        log.error("backup prune failed", err);
      }
    }
  } catch (err) {
    pruneFailed++;
    log.error("backup prune failed", err);
  }
  return { pruned, pruneFailed };
}

/**
 * Lines split on "\n" only: JSON leaves U+2028 and U+2029 unescaped, and `readline` splits there.
 */
async function* lines(input: AsyncIterable<Buffer>): AsyncGenerator<string> {
  const decoder = new StringDecoder("utf8");
  let rest = "";
  for await (const chunk of input) {
    const parts = (rest + decoder.write(chunk)).split("\n");
    rest = parts.pop()!;
    yield* parts;
  }
  rest += decoder.end();
  if (rest !== "") throw new BackupError("bad_archive"); // every line ends with a newline
}

/** Decrypts an archive and checks its checksum and counts; `onBatch` receives the documents. */
export async function verifyArchive(
  key: Buffer,
  file: Buffer,
  onBatch?: (collection: string, docs: Document[]) => Promise<void>,
): Promise<BackupHeader> {
  const { header, body } = decryptArchive(key, file);
  const known = new Set<string>(BACKUP_COLLECTIONS);
  if (Object.keys(header.counts).some((c) => !known.has(c))) throw new BackupError("bad_archive");
  const hash = createHash("sha256");
  const seen: Record<string, number> = {};
  let batch: Document[] = [];
  let current = "";
  const flush = async () => {
    if (batch.length > 0 && onBatch) await onBatch(current, batch);
    batch = [];
  };
  for await (const line of lines(Readable.from([body]).pipe(createGunzip()))) {
    hash.update(`${line}\n`);
    const { c, d } = EJSON.parse(line, { relaxed: false }) as { c: string; d: Document };
    if (!known.has(c)) throw new BackupError("bad_archive");
    if (c !== current) await flush();
    current = c;
    seen[c] = (seen[c] ?? 0) + 1;
    batch.push(d);
    if (batch.length >= INSERT_BATCH) await flush();
  }
  await flush();
  if (hash.digest("hex") !== header.sha256) throw new BackupError("checksum_mismatch");
  for (const [c, n] of Object.entries(header.counts)) {
    if ((seen[c] ?? 0) !== n) throw new BackupError("count_mismatch");
  }
  return header;
}

/**
 * Restores an archive into `target`, refusing the production database without `confirmProduction`
 * and a non-empty one without `replace` (which empties the backed-up collections). Indexes are
 * the caller's (`ensureIndexes`).
 */
export async function restoreArchive(opts: {
  key: Buffer;
  file: Buffer;
  target: Db;
  replace?: boolean;
  confirmProduction?: boolean;
}): Promise<BackupHeader> {
  const { target } = opts;
  if (target.databaseName.toLowerCase() === PRODUCTION_DB_NAME && !opts.confirmProduction) {
    throw new BackupError("production_confirm_required");
  }
  const header = await verifyArchive(opts.key, opts.file); // never write from a bad archive
  for (const c of BACKUP_COLLECTIONS) {
    if ((await target.collection(c).countDocuments({}, { limit: 1 })) === 0) continue;
    if (!opts.replace) throw new BackupError("target_not_empty");
    await target.collection(c).deleteMany({});
  }
  await verifyArchive(opts.key, opts.file, async (c, docs) => {
    await target.collection(c).insertMany(docs, { ordered: true, bypassDocumentValidation: true });
  });
  return header;
}
