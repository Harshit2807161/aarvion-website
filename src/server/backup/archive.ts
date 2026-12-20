import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * The archive format: MAGIC (8) | key id (8) | IV (12) | AES-256-GCM ciphertext | tag (16), with
 * MAGIC and the key id as additional data. Plaintext: a 4-byte header length, the JSON header,
 * then the gzip of one canonical-EJSON line `{"c":<collection>,"d":<document>}` per document (so
 * every BSON type survives); the header's `sha256` is over those lines. The key id (8 bytes of a
 * SHA-256 of the key) tells a wrong key from a damaged file and reveals nothing usable.
 */
export const MAGIC = Buffer.from("AARVBAK1", "ascii");
const KEY_ID_BYTES = 8;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const PREFIX_BYTES = MAGIC.length + KEY_ID_BYTES + IV_BYTES;

export type BackupHeader = {
  format: 1;
  createdAt: string;
  database: string;
  /** `snapshot`: one point in time for every collection; `per_collection`: the fallback. */
  consistency: "snapshot" | "per_collection";
  counts: Record<string, number>;
  sha256: string;
};

/** A refused archive. `code` is what the CLI prints: never a key, a byte or a document. */
export class BackupError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "BackupError";
    this.code = code;
  }
}

export function keyId(key: Buffer): Buffer {
  const hash = createHash("sha256").update("aarvion-backup-key-id\0").update(key);
  return hash.digest().subarray(0, KEY_ID_BYTES);
}

/**
 * Encrypts header + gzip body. Each body chunk is replaced by its ciphertext as it goes, so the
 * archive is never held twice; the result is the archive as a list of chunks, ready to upload.
 */
export function encryptArchive(key: Buffer, header: BackupHeader, body: Buffer[]): Buffer[] {
  const iv = randomBytes(IV_BYTES);
  const id = keyId(key);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.concat([MAGIC, id]));
  const json = Buffer.from(JSON.stringify(header), "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(json.length);
  const out = [Buffer.concat([MAGIC, id, iv]), cipher.update(Buffer.concat([len, json]))];
  for (let i = 0; i < body.length; i++) {
    out.push(cipher.update(body[i]!));
    body[i] = Buffer.alloc(0); // release the plaintext chunk
  }
  out.push(cipher.final(), cipher.getAuthTag());
  return out;
}

/**
 * Decrypts and authenticates a whole archive. Throws `BackupError`: `not_an_archive` (wrong magic
 * or too short), `wrong_key` (made with another BACKUP_KEY), `tampered` (any changed byte).
 */
export function decryptArchive(key: Buffer, file: Buffer): { header: BackupHeader; body: Buffer } {
  if (file.length < PREFIX_BYTES + TAG_BYTES + 4 || !file.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new BackupError("not_an_archive");
  }
  const id = file.subarray(MAGIC.length, MAGIC.length + KEY_ID_BYTES);
  if (!id.equals(keyId(key))) throw new BackupError("wrong_key");
  const iv = file.subarray(MAGIC.length + KEY_ID_BYTES, PREFIX_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(Buffer.concat([MAGIC, id]));
  decipher.setAuthTag(file.subarray(file.length - TAG_BYTES));
  const ciphertext = file.subarray(PREFIX_BYTES, file.length - TAG_BYTES);
  let plain: Buffer;
  try {
    plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new BackupError("tampered");
  }
  // Authenticated: the header is the one this code wrote.
  const len = plain.readUInt32BE(0);
  const header = JSON.parse(plain.subarray(4, 4 + len).toString("utf8")) as BackupHeader;
  if (header.format !== 1) throw new BackupError("unknown_format");
  return { header, body: plain.subarray(4 + len) };
}
