import { MongoServerError } from "mongodb";
import { getDb } from "../db/client.ts";
import { registerIndexes } from "../db/indexes.ts";

/**
 * The webhook's event dedupe store (O12). Razorpay retries an event for about a day and may
 * deliver it twice, so each delivery first claims its event id here: one claim handles it, a
 * repeat of a handled event is a `duplicate`, and a repeat while another delivery is still
 * handling it is `in_progress` (the route answers 409 and Razorpay retries). A claim older than
 * `WEBHOOK_CLAIM_MS` (its delivery died) or a `failed` event is taken over by the next delivery.
 * Rows hold the event id and name only, never the body. No function takes a clock: callers pass
 * `now`.
 */
export const WEBHOOK_EVENTS_COLLECTION = "webhook_events";

/** A claim this old is presumed dead and may be taken over. */
export const WEBHOOK_CLAIM_MS = 5 * 60_000;
/** Rows expire 90 days after the first delivery; a replay older than that is handled again. */
export const WEBHOOK_EVENT_TTL_SEC = 7_776_000;

registerIndexes(WEBHOOK_EVENTS_COLLECTION, [
  { key: { receivedAt: 1 }, name: "receivedAt_ttl", expireAfterSeconds: WEBHOOK_EVENT_TTL_SEC },
]);

export type WebhookEventDoc = {
  /** `x-razorpay-event-id`, or the SHA-256 hex of the raw body when the header is absent. */
  _id: string;
  event: string;
  status: "processing" | "done" | "failed";
  claimedAt: Date;
  processedAt: Date | null;
  /** The first delivery; the TTL counts from here and a takeover keeps it. */
  receivedAt: Date;
};

export type ClaimResult = "claimed" | "duplicate" | "in_progress";

const events = async () => (await getDb()).collection<WebhookEventDoc>(WEBHOOK_EVENTS_COLLECTION);

/**
 * Claims event `id` for handling. A new id is inserted as `processing` → `claimed`. An existing
 * one is taken over with one conditional update when it is `failed` or its claim is older than
 * `WEBHOOK_CLAIM_MS` → `claimed` (of concurrent takeovers one wins); otherwise a `done` row is
 * `duplicate` and a live claim `in_progress`.
 */
export async function claimEvent(id: string, event: string, now: Date): Promise<ClaimResult> {
  const col = await events();
  try {
    await col.insertOne({
      _id: id,
      event,
      status: "processing",
      claimedAt: now,
      processedAt: null,
      receivedAt: now,
    });
    return "claimed";
  } catch (e) {
    if (!(e instanceof MongoServerError && e.code === 11000)) throw e;
  }
  const staleBefore = new Date(now.getTime() - WEBHOOK_CLAIM_MS);
  const taken = await col.updateOne(
    {
      _id: id,
      $or: [{ status: "failed" }, { status: "processing", claimedAt: { $lt: staleBefore } }],
    },
    { $set: { status: "processing", claimedAt: now, processedAt: null } },
  );
  if (taken.modifiedCount === 1) return "claimed";
  const row = await col.findOne({ _id: id }, { projection: { status: 1 } });
  // No row: it expired in between. Razorpay retries, and the retry inserts it afresh.
  return row?.status === "done" ? "duplicate" : "in_progress";
}

/**
 * Records the outcome of a claimed event. Only a `processing` row changes, so a delivery that
 * finishes after its stale claim was taken over cannot turn a `done` row back into `failed`.
 */
export async function finishEvent(id: string, status: "done" | "failed", now: Date): Promise<void> {
  await (
    await events()
  ).updateOne({ _id: id, status: "processing" }, { $set: { status, processedAt: now } });
}
