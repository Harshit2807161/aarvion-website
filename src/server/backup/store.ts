import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { EnvError, type Env } from "../env.ts";
import { isMockForbidden } from "../providers/guard.ts";

/**
 * `backups/db/<YYYYMMDDTHHMMSSZ>-<6 hex>.aarvbak` in the private Blob store (or FILE_STORE_LOCAL_DIR
 * locally). Not the FileStore, which is fenced to prescription keys: no prescription route or the
 * sweep (`rx/`, `rx-staging/` only) can reach a backup.
 */
export const BACKUP_PREFIX = "backups/db/";
const KEY = /^backups\/db\/(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-[0-9a-f]{6}\.aarvbak$/;

export type BackupItem = { key: string; at: Date; size: number };

export interface BackupStore {
  put(key: string, chunks: Buffer[]): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
  /** Every archive under the prefix, oldest first; keys that do not parse are left out. */
  list(): Promise<BackupItem[]>;
}

export function backupKeyFor(at: Date): string {
  const stamp = at.toISOString().slice(0, 19).replace(/[-:]/g, "");
  return `${BACKUP_PREFIX}${stamp}Z-${randomBytes(3).toString("hex")}.aarvbak`;
}

/** The time in a backup key, or null for any other key. */
export function backupTimeOf(key: string): Date | null {
  const m = KEY.exec(key);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  return new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}Z`);
}

const sorted = (items: BackupItem[]) => items.sort((a, b) => a.at.getTime() - b.at.getTime());

/**
 * The backups' own private Blob store (BACKUP_BLOB_READ_WRITE_TOKEN, never the prescription store's
 * token). Unset: an EnvError wherever mocks are forbidden, `null` (no backup) on other Vercel
 * scopes, and a local folder elsewhere.
 */
export async function createBackupStore(env: Env): Promise<BackupStore | null> {
  const token = process.env.BACKUP_BLOB_READ_WRITE_TOKEN?.trim();
  if (token) return blobStore(token);
  if (isMockForbidden()) throw new EnvError("BACKUP_BLOB_READ_WRITE_TOKEN must be set");
  return env.VERCEL_ENV === undefined ? localStore(env.FILE_STORE_LOCAL_DIR) : null;
}

async function blobStore(token: string): Promise<BackupStore> {
  const { del, get, list, put } = await import("@vercel/blob");
  return {
    async put(key, chunks) {
      // Multipart buffers and retries each part, so a retry never resends a half-read stream.
      await put(key, Readable.from(chunks), {
        access: "private",
        contentType: "application/octet-stream",
        addRandomSuffix: false,
        allowOverwrite: false,
        multipart: true,
        token,
      });
    },
    async get(key) {
      const res = await get(key, { access: "private", useCache: false, token });
      if (!res || res.statusCode !== 200) return null;
      return Buffer.from(await new Response(res.stream).arrayBuffer());
    },
    delete: (key) => del(key, { token }),
    async list() {
      const items: BackupItem[] = [];
      for (let cursor: string | undefined, more = true; more;) {
        const res = await list({ prefix: BACKUP_PREFIX, cursor, limit: 1000, token });
        for (const b of res.blobs) {
          const at = backupTimeOf(b.pathname);
          if (at) items.push({ key: b.pathname, at, size: b.size });
        }
        [cursor, more] = [res.cursor, res.hasMore && !!res.cursor];
      }
      return sorted(items);
    },
  };
}

function localStore(root: string): BackupStore {
  const dir = join(root, BACKUP_PREFIX);
  const path = (key: string) => {
    if (!backupTimeOf(key)) throw new Error("not a backup key");
    return join(root, key);
  };
  return {
    async put(key, chunks) {
      await mkdir(dir, { recursive: true });
      await pipeline(Readable.from(chunks), createWriteStream(path(key), { flags: "wx" }));
    },
    get: (key) => readFile(path(key)).catch(() => null),
    delete: (key) => rm(path(key), { force: true }),
    async list() {
      const names = await readdir(dir).catch(() => [] as string[]);
      const items: BackupItem[] = [];
      for (const name of names) {
        const key = BACKUP_PREFIX + name;
        const at = backupTimeOf(key);
        if (at) items.push({ key, at, size: (await stat(join(dir, name))).size });
      }
      return sorted(items);
    },
  };
}
