import { randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { getBackupKey } from "../env.ts";
import { PERSONAL_DATA } from "../privacy/inventory.ts";
import { BackupError, decryptArchive, encryptArchive, type BackupHeader } from "./archive.ts";
import { BACKUP_COLLECTIONS, NOT_BACKED_UP } from "./backup.ts";
import { backupKeyFor, backupTimeOf } from "./store.ts";

const header: BackupHeader = {
  format: 1,
  createdAt: "2026-12-19T05:07:00.000Z",
  database: "aarvion_test",
  consistency: "snapshot",
  counts: { orders: 1 },
  sha256: "ab".repeat(32),
};
const body = () => [gzipSync('{"c":"orders","d":{}}\n')];
const archive = (key: Buffer) => Buffer.concat(encryptArchive(key, header, body()));

describe("backup archive encryption", () => {
  it("round-trips the header and the body, and never contains them in clear", () => {
    const key = randomBytes(32);
    const file = archive(key);
    expect(file.includes(Buffer.from("aarvion_test"))).toBe(false);
    const out = decryptArchive(key, file);
    expect(out.header).toEqual(header);
    expect(out.body.equals(body()[0]!)).toBe(true);
    expect(archive(key).equals(file), "a fresh IV per archive").toBe(false);
  });

  it("detects any changed byte: in the ciphertext, the tag, the IV or the key id", () => {
    const key = randomBytes(32);
    const file = archive(key);
    for (const at of [file.length - 30, file.length - 1, 20]) {
      const bad = Buffer.from(file);
      bad[at]! ^= 1;
      expect(() => decryptArchive(key, bad), `byte ${at}`).toThrow(new BackupError("tampered"));
    }
    const badId = Buffer.from(file);
    badId[9]! ^= 1;
    expect(() => decryptArchive(key, badId)).toThrow(new BackupError("wrong_key"));
  });

  it("tells a wrong key, a truncated file and another file apart", () => {
    const file = archive(randomBytes(32));
    expect(() => decryptArchive(randomBytes(32), file)).toThrow(new BackupError("wrong_key"));
    const key = randomBytes(32);
    expect(() => decryptArchive(key, archive(key).subarray(0, 60))).toThrow(
      new BackupError("tampered"),
    );
    expect(() => decryptArchive(key, Buffer.from("PK\x03\x04 not a backup at all"))).toThrow(
      new BackupError("not_an_archive"),
    );
  });
});

describe("getBackupKey", () => {
  afterEach(() => {
    delete process.env.BACKUP_KEY;
  });

  it("is null when unset or blank, so the backup does nothing", () => {
    expect(getBackupKey()).toBeNull();
    process.env.BACKUP_KEY = "  ";
    expect(getBackupKey()).toBeNull();
  });

  it("decodes 32 bytes of base64 and refuses anything else without echoing it", () => {
    const key = randomBytes(32);
    process.env.BACKUP_KEY = key.toString("base64");
    expect(getBackupKey()!.equals(key)).toBe(true);
    for (const bad of [randomBytes(16).toString("base64"), key.toString("hex"), "x".repeat(44)]) {
      process.env.BACKUP_KEY = bad;
      expect(() => getBackupKey()).toThrow(/^BACKUP_KEY must be 32 bytes in base64$/);
    }
  });
});

describe("backup keys and coverage", () => {
  it("names each archive by its UTC time and reads the time back", () => {
    const at = new Date("2026-12-19T05:07:09.123Z");
    const key = backupKeyFor(at);
    expect(key).toMatch(/^backups\/db\/20261219T050709Z-[0-9a-f]{6}\.aarvbak$/);
    expect(backupTimeOf(key)).toEqual(new Date("2026-12-19T05:07:09Z"));
    expect(backupTimeOf("rx/abc/def.webp")).toBeNull();
  });

  it("decides every collection in the privacy inventory: backed up or left out, never both", () => {
    const listed = [...BACKUP_COLLECTIONS, ...Object.keys(NOT_BACKED_UP)];
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed.sort()).toEqual(PERSONAL_DATA.map((e) => e.collection).sort());
  });
});
