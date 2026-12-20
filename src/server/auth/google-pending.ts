import { createHash, randomBytes } from "node:crypto";
import { getDb } from "../db/client.ts";
import { registerIndexes } from "../db/indexes.ts";

export const GOOGLE_PENDING_COLLECTION = "google_signins";
export const GOOGLE_PENDING_TTL_MS = 600_000;

registerIndexes(GOOGLE_PENDING_COLLECTION, [
  { key: { expiresAt: 1 }, name: "expiresAt_ttl", expireAfterSeconds: 0 },
]);

/**
 * A Google sign-in waiting for the customer's next step: the sign-up details (`trusted`: Google
 * runs the address), or our own email code first. Kept 10 minutes, used once, and found only by
 * the browser's token, of which just the hash is stored.
 */
export type GooglePending = {
  sub: string;
  /** Normalised. */
  email: string;
  trusted: boolean;
  name: string | null;
};
type PendingDoc = GooglePending & { _id: string; createdAt: Date; expiresAt: Date };

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const collection = async () => (await getDb()).collection<PendingDoc>(GOOGLE_PENDING_COLLECTION);

export async function savePending(pending: GooglePending, now: Date): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + GOOGLE_PENDING_TTL_MS);
  await (await collection()).insertOne({ _id: hash(token), ...pending, createdAt: now, expiresAt });
  return token;
}

/** The live record, left in place. The TTL monitor is lazy, so the expiry is checked here. */
export async function peekPending(token: string, now: Date): Promise<GooglePending | null> {
  return (await collection()).findOne({ _id: hash(token), expiresAt: { $gt: now } });
}

/** Takes the record: of two callers, one gets it. With `email`, only a record for that address. */
export async function takePending(
  token: string,
  now: Date,
  email?: string,
): Promise<GooglePending | null> {
  return (await collection()).findOneAndDelete({
    _id: hash(token),
    expiresAt: { $gt: now },
    ...(email === undefined ? {} : { email: { $eq: email } }),
  });
}
