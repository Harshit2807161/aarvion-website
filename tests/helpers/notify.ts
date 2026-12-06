import { ObjectId } from "mongodb";
import { getDb } from "../../src/server/db/client";
import {
  NOTIFICATIONS_COLLECTION,
  type NotificationDoc,
} from "../../src/server/notifications/outbox";
import { OUTBOX_TTL_MS, dedupeKey } from "../../src/server/notifications/rules";

/** A recorded request made through `fakeFetch`; the body is parsed JSON (or null). */
export type FakeRequest = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
};

/** What the fake answers: a status and JSON body, or an error to reject with. */
export type FakeReply = { status: number; json?: unknown } | { reject: unknown };

/**
 * A `fetch` stand-in for the notification adapters: it records every request and answers each one
 * with the next reply (the last one repeats). Tests inject it as `fetchImpl`, so no network and no
 * MSW are needed.
 */
export function fakeFetch(...replies: FakeReply[]) {
  const requests: FakeRequest[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    const raw = typeof init?.body === "string" ? init.body : null;
    requests.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers,
      body: raw === null ? null : JSON.parse(raw),
    });
    const reply = replies[Math.min(requests.length - 1, replies.length - 1)];
    if (!reply) throw new Error("fakeFetch: no reply configured");
    if ("reject" in reply) throw reply.reject;
    return new Response(reply.json === undefined ? null : JSON.stringify(reply.json), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { fetch: impl, requests };
}

/** Valid `NotifyVars` for order `AAR-2611-00042` with `APP_URL=https://x.test` (stub it). */
export const NOTIFY_VARS = {
  number: "AAR-2611-00042",
  link: "https://x.test/order/AAR-2611-00042",
  courier: null,
  awb: null,
  trackingUrl: null,
} as const;

/**
 * Inserts one raw `notifications` document (default: a due `pending` order_placed SMS at `now`),
 * bypassing `enqueueNotification`, so tests can stage any status, lease or attempt count.
 */
export async function seedNotification(
  now: Date,
  overrides: Partial<NotificationDoc> = {},
): Promise<NotificationDoc> {
  const orderId = overrides.orderId ?? new ObjectId();
  const channel = overrides.channel ?? "sms";
  const doc: NotificationDoc = {
    _id: new ObjectId(),
    dedupeKey: dedupeKey({ orderId: orderId.toHexString(), seq: 0, channel }),
    type: "order_placed",
    channel,
    userId: new ObjectId(),
    orderId,
    vars: { ...NOTIFY_VARS },
    status: "pending",
    attempts: 0,
    nextAttemptAt: now,
    leaseUntil: null,
    lastError: null,
    providerMessageId: null,
    toMasked: null,
    createdAt: now,
    updatedAt: now,
    sentAt: null,
    expiresAt: new Date(now.getTime() + OUTBOX_TTL_MS),
    ...overrides,
  };
  const db = await getDb();
  await db.collection<NotificationDoc>(NOTIFICATIONS_COLLECTION).insertOne(doc);
  return doc;
}
