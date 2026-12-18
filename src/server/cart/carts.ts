import { ObjectId, type ClientSession } from "mongodb";
import { getDb } from "../db/client.ts";
import { registerIndexes } from "../db/indexes.ts";
import { CART_TTL_SEC } from "../privacy/inventory.ts";
import { HttpError } from "../http.ts";
import type { CartBlock, CartLine } from "./rules.ts";

export const CARTS_COLLECTION = "carts";

registerIndexes(CARTS_COLLECTION, [
  // A cart nobody has changed for 180 days expires. `updatedAt` is set on every write, and a
  // placement needs the cart only within the 60-minute payment window. A new name, never a change.
  { key: { updatedAt: 1 }, name: "updatedAt_ttl", expireAfterSeconds: CART_TTL_SEC },
]);

/**
 * One document per user, `_id` = the user's id. `lines` is an array in add order, never a
 * slug-keyed object. `rev` is the compare-and-set version. No price is ever stored: prices are
 * derived from the catalogue's MRP when a cart is read (`service.ts`).
 */
export type CartDoc = {
  _id: ObjectId;
  lines: CartLine[];
  rev: number;
  createdAt: Date;
  updatedAt: Date;
  /**
   * Set by a prepaid placement (`markCartPlacing`): the order it created and when. It is a
   * write-set marker only. It exists so a prepaid placement writes this document, as a COD one
   * does by clearing it, and a privacy erase (which deletes the cart) conflicts with a placement
   * running at the same time. It may be stale (it outlives a capture, a cancel and later edits,
   * so the order it names can be long finished) and nothing ever reads it.
   */
  placing?: { orderId: ObjectId; at: Date };
  /**
   * Set by a staff `openReturn` (`fenceUserCart`): a fresh id per write, so the write always
   * modifies the document. Like `placing`, a write-set marker that nothing reads: it puts the
   * cart in the return's transaction, so a privacy erase running at the same time conflicts
   * with it instead of both committing (H16 m13).
   */
  fence?: ObjectId;
};

/**
 * Lost races before a write gives up with 409 `cart_conflict`. Every lost race means another
 * writer won, so with N concurrent writers one needs at most N attempts. The plan's ruling says 3;
 * that cannot satisfy its own Review Focus 1 (25 parallel adds must all land), so this is 25, the
 * most concurrent writers one cart can see before it hits its 20-pack cap. A double tap or two
 * tabs (2 writers) never comes near it.
 */
const MAX_ATTEMPTS = 25;
/** A total time budget for one `mutateCart`, so a slow database cannot hold a request for 25 round trips. */
const DEADLINE_MS = 2000;
/** Capped exponential backoff with full jitter spreads losers out instead of colliding again. */
const backoffMs = (attempt: number) => Math.random() * Math.min(50, 2 ** attempt);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function carts() {
  return (await getDb()).collection<CartDoc>(CARTS_COLLECTION);
}

export async function readCart(userId: ObjectId): Promise<CartDoc | null> {
  return (await carts()).findOne({ _id: userId });
}

/**
 * Empties the cart only if it is still at `rev`, and bumps `rev`, so a cart edited since it was
 * priced is never wiped. True when this call cleared it. With `session` the clear joins that
 * transaction (a COD placement clears in the order's transaction; a capture clears in its own).
 */
export async function clearCart(
  userId: ObjectId,
  rev: number,
  now: Date,
  session?: ClientSession,
): Promise<boolean> {
  const res = await (
    await carts()
  ).updateOne(
    { _id: userId, rev },
    { $set: { lines: [], updatedAt: now }, $inc: { rev: 1 } },
    { session },
  );
  return res.modifiedCount === 1;
}

/**
 * A prepaid placement's write to the cart, at the `rev` it priced, in the placement's transaction.
 * The cart is kept until payment, so nothing else changes; the write exists to put the cart in
 * the transaction's write set (snapshot transactions conflict only on writes). A concurrent erase
 * deleting the cart, or an edit bumping `rev`, then makes one of the two retry and see the other.
 * False when the cart moved: the placement answers `cart_changed`. `orderId` is unique per
 * attempt, so the update always modifies the document.
 */
export async function markCartPlacing(
  userId: ObjectId,
  rev: number,
  orderId: ObjectId,
  now: Date,
  session: ClientSession,
): Promise<boolean> {
  const res = await (
    await carts()
  ).updateOne({ _id: userId, rev }, { $set: { placing: { orderId, at: now } } }, { session });
  return res.modifiedCount === 1;
}

/**
 * Writes the user's cart document in `session`'s transaction, creating an empty one (`rev` 1) if
 * there is none, so the transaction conflicts with a concurrent erase, which upserts and deletes
 * that same document. Nothing else changes: `lines`, `rev` and `updatedAt` of an existing cart stay.
 */
export async function fenceUserCart(
  userId: ObjectId,
  now: Date,
  session: ClientSession,
): Promise<void> {
  await (
    await carts()
  ).updateOne(
    { _id: userId },
    {
      $set: { fence: new ObjectId() },
      $setOnInsert: { lines: [], rev: 1, createdAt: now, updatedAt: now },
    },
    { upsert: true, session },
  );
}

export type CartMutation = {
  lines: readonly CartLine[];
  blocked?: CartBlock | null;
  trimmed?: boolean;
};

/**
 * Applies `fn` to the user's current lines and stores the result with a compare-and-set on
 * `rev`, so two writers can never both win from the same starting cart and no write is lost.
 * `fn` runs again on a fresh read after a lost race; it must be pure. When `fn` returns the array
 * it was given nothing is written (a refused or no-op change). A missing cart is inserted with
 * `rev: 1`; an E11000 from two racing inserts counts as a lost race. After `MAX_ATTEMPTS` lost races, or once
 * `DEADLINE_MS` has passed, this throws `HttpError(409, "cart_conflict")` (`limits` exist so a test can
 * reach that cheaply).
 */
export async function mutateCart(
  userId: ObjectId,
  now: Date,
  fn: (lines: readonly CartLine[]) => CartMutation,
  limits: { maxAttempts?: number; deadlineMs?: number } = {},
): Promise<{ lines: CartLine[]; blocked: CartBlock | null; trimmed: boolean }> {
  const { maxAttempts = MAX_ATTEMPTS, deadlineMs = DEADLINE_MS } = limits;
  // performance.now() is monotonic and is not the wall clock, so the "no Date.now()" rule holds.
  const start = performance.now();
  const col = await carts();
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0 && performance.now() - start >= deadlineMs) break;
    const doc = await col.findOne({ _id: userId });
    const before: readonly CartLine[] = doc?.lines ?? [];
    const out = fn(before);
    const result = {
      lines: [...out.lines],
      blocked: out.blocked ?? null,
      trimmed: out.trimmed ?? false,
    };
    if (out.lines === before) return result;
    if (!doc) {
      try {
        await col.insertOne({
          _id: userId,
          lines: result.lines,
          rev: 1,
          createdAt: now,
          updatedAt: now,
        });
        return result;
      } catch (err) {
        if ((err as { code?: number }).code !== 11000) throw err;
        await sleep(backoffMs(attempt));
        continue;
      }
    }
    const res = await col.updateOne(
      { _id: userId, rev: doc.rev },
      { $set: { lines: result.lines, updatedAt: now }, $inc: { rev: 1 } },
    );
    if (res.modifiedCount === 1) return result;
    await sleep(backoffMs(attempt));
  }
  throw new HttpError(409, "cart_conflict");
}
