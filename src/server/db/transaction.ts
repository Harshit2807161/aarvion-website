import type { ClientSession } from "mongodb";
import { getMongoClient } from "./client.ts";

/**
 * Atomicity must not depend on the cluster default: a snapshot read of the transaction's start
 * and a majority write on commit.
 */
export const TRANSACTION_OPTIONS = {
  readConcern: { level: "snapshot" },
  writeConcern: { w: "majority" },
} as const;

/**
 * Runs `fn` in one transaction on a fresh session and returns its value once the commit is
 * acknowledged. Every write inside `fn` must pass `session`, or it is not part of the transaction.
 *
 * The driver retries `fn` from the start after a `TransientTransactionError` (a write conflict,
 * for example), so `fn` must start from a clean state and must not cause side effects outside
 * the database. A thrown error aborts the transaction and is rethrown. An unknown commit result
 * (the driver's commit retries ran out, or the commit hit its time limit) is rethrown as it is:
 * the writes may or may not have landed, so the caller must read back before acting on either.
 */
export async function withTransaction<T>(fn: (session: ClientSession) => Promise<T>): Promise<T> {
  const client = await getMongoClient();
  return client.withSession((s) => s.withTransaction(() => fn(s), TRANSACTION_OPTIONS));
}
