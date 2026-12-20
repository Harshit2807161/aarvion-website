import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getEnv, resetEnvForTests } from "../env.ts";
import { backupKeyFor, backupTimeOf, createBackupStore } from "./store.ts";

const blob = vi.hoisted(() => ({ put: vi.fn(), get: vi.fn(), del: vi.fn(), list: vi.fn() }));
vi.mock("@vercel/blob", () => blob);

const K1 = "backups/db/20261219T050700Z-aaaaaa.aarvbak";
const K2 = "backups/db/20261219T060700Z-bbbbbb.aarvbak";
const store = async () => (await createBackupStore(getEnv()))!;

beforeEach(() => {
  for (const f of Object.values(blob)) f.mockReset();
  process.env.BACKUP_BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_backup_store_token";
  process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_prescription_store_token";
  resetEnvForTests();
});
afterEach(() => {
  delete process.env.BACKUP_BLOB_READ_WRITE_TOKEN;
  delete process.env.BLOB_READ_WRITE_TOKEN;
});

describe("backup keys", () => {
  it("names each archive by its UTC time and reads the time back", () => {
    const key = backupKeyFor(new Date("2026-12-19T05:07:09.123Z"));
    expect(key).toMatch(/^backups\/db\/20261219T050709Z-[0-9a-f]{6}\.aarvbak$/);
    expect(backupTimeOf(key)).toEqual(new Date("2026-12-19T05:07:09Z"));
    expect(backupTimeOf("rx/abc/def.webp")).toBeNull();
  });
});

describe("the Blob backup store", () => {
  it("uploads privately, multipart, never overwriting, with the backup store's token only", async () => {
    await (await store()).put(K1, [Buffer.from("ab"), Buffer.from("cd")]);
    const [key, body, opts] = blob.put.mock.calls[0]!;
    expect(key).toBe(K1);
    expect(body).toBeInstanceOf(Readable);
    expect(opts).toEqual({
      access: "private",
      contentType: "application/octet-stream",
      addRandomSuffix: false,
      allowOverwrite: false,
      multipart: true,
      token: "vercel_blob_rw_backup_store_token",
    });
  });

  it("lists every page under backups/db/, skips other keys and sorts oldest first", async () => {
    const at = new Date();
    blob.list
      .mockResolvedValueOnce({ blobs: [{ pathname: K2, size: 2 }], hasMore: true, cursor: "c1" })
      .mockResolvedValueOnce({
        blobs: [
          { pathname: K1, size: 1 },
          { pathname: "backups/db/notes.txt", size: 9, uploadedAt: at },
        ],
        hasMore: false,
      });
    expect(await (await store()).list()).toEqual([
      { key: K1, at: new Date("2026-12-19T05:07:00Z"), size: 1 },
      { key: K2, at: new Date("2026-12-19T06:07:00Z"), size: 2 },
    ]);
    expect(blob.list.mock.calls.map((c) => [c[0].prefix, c[0].cursor, c[0].token])).toEqual([
      ["backups/db/", undefined, "vercel_blob_rw_backup_store_token"],
      ["backups/db/", "c1", "vercel_blob_rw_backup_store_token"],
    ]);
  });

  it("stops listing when more pages are announced without a cursor", async () => {
    blob.list.mockResolvedValueOnce({ blobs: [], hasMore: true });
    expect(await (await store()).list()).toEqual([]);
    expect(blob.list).toHaveBeenCalledTimes(1);
  });

  it("reads a 200 into bytes and anything else (missing, 304) as null", async () => {
    const s = await store();
    blob.get.mockResolvedValueOnce({ statusCode: 200, stream: new Blob(["xyz"]).stream() });
    expect((await s.get(K1))?.toString()).toBe("xyz");
    blob.get.mockResolvedValueOnce(null);
    expect(await s.get(K1)).toBeNull();
    blob.get.mockResolvedValueOnce({ statusCode: 304, stream: null });
    expect(await s.get(K1)).toBeNull();
    expect(blob.get.mock.calls[0]![1]).toMatchObject({ access: "private", useCache: false });
  });

  it("deletes with the backup store's token", async () => {
    await (await store()).delete(K1);
    expect(blob.del).toHaveBeenCalledWith(K1, { token: "vercel_blob_rw_backup_store_token" });
  });
});
