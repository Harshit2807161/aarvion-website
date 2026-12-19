/**
 * Pure notification rules: message types, the trigger table, dedupe keys, backoff, channel choice
 * and the vars schema. No DB, no clock (callers pass `now`), no imports at runtime except zod.
 * Messages carry no Rx content, amount, item or address: see `NotifyVars` for the whole payload.
 */
import { z } from "zod";
import type { OrderStatus } from "@/server/orders/status";

export const NOTIFY_TYPES = [
  "order_placed",
  "rx_approved",
  /** The prescription was rejected, so the order is cancelled (owner, 2026-12-19). */
  "rx_rejected",
  "shipped",
  "delivered",
  "cancelled",
  "refunded",
  /** A packed order cancelled because an item is out of stock (D24 I2). */
  "out_of_stock",
  /** A shipped order the courier returned to us, cancelled `rto` (D24 I2). */
  "returned_to_sender",
  /** Put on hold by staff, or a revoked approval: the customer must act. */
  "on_hold",
] as const;
export type NotifyType = (typeof NOTIFY_TYPES)[number];

export const NOTIFY_CHANNELS = ["sms", "email"] as const;
export type NotifyChannel = (typeof NOTIFY_CHANNELS)[number];

/** The DLT templates: OTP (sent directly, never through the outbox) plus one per message type. */
export const SMS_TEMPLATES = ["otp", ...NOTIFY_TYPES] as const;
export type SmsTemplate = (typeof SMS_TEMPLATES)[number];

/**
 * The trigger table, read off the status change an order just made. Status changes only: `refunded`
 * is raised by `enqueueRefunded` when `payment.status` becomes `refunded`, never here.
 * An abandoned payment (`pending_payment -> cancelled`) sends nothing: the customer never saw
 * "placed". A cancel because the prescription was rejected is `rx_rejected` whatever it left. Merged `ORDER_EDGES` reach `on_hold` from placed, confirmed and packed, and
 * `cancelled` from pending_payment, placed, on_hold, confirmed, packed and shipped; all of those
 * are covered. A cancel after packing has one reason per status (`LATE_CANCEL_REASON`), so its
 * own words follow from the status it left: packed is `out_of_stock`, shipped `returned_to_sender`.
 */
export function notifyTypeFor(i: {
  from: OrderStatus | null;
  to: OrderStatus;
  /** `OrderDoc.rxRequired`: an order with no prescription is confirmed without any Rx approval. */
  rxRequired: boolean;
  /** The cancel's reason is `RX_REJECTED_CANCEL_REASON`. */
  rxRejected?: boolean;
}): NotifyType | null {
  switch (i.to) {
    case "placed":
      return i.from === null || i.from === "pending_payment" ? "order_placed" : null;
    case "confirmed":
      return i.rxRequired ? "rx_approved" : null;
    case "on_hold":
      return "on_hold";
    case "shipped":
      return "shipped";
    case "delivered":
      return "delivered";
    case "cancelled":
      if (i.rxRejected) return "rx_rejected";
      if (i.from === "packed") return "out_of_stock";
      if (i.from === "shipped") return "returned_to_sender";
      return i.from === "pending_payment" ? null : "cancelled";
    default:
      return null;
  }
}

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/;

/**
 * `order:<orderIdHex>:<seq>:<channel>`. `seq` is the index of the `statusHistory` entry the change
 * pushed (so a real repeat, such as on hold -> confirmed -> on hold, gets a new key and a replay
 * of the same change does not), `"placed"` for a COD order's placement (it is inserted with an empty
 * `statusHistory`, and index 0 belongs to its first status change), or `"refund"`.
 */
export function dedupeKey(i: {
  orderId: string;
  seq: number | "placed" | "refund";
  channel: NotifyChannel;
}): string {
  if (!OBJECT_ID_HEX.test(i.orderId))
    throw new Error("dedupeKey: orderId must be 24 hex characters");
  if (
    i.seq !== "refund" &&
    i.seq !== "placed" &&
    !(typeof i.seq === "number" && Number.isSafeInteger(i.seq) && i.seq >= 0)
  ) {
    throw new Error("dedupeKey: seq must be a non-negative integer, 'placed' or 'refund'");
  }
  if (!(NOTIFY_CHANNELS as readonly string[]).includes(i.channel)) {
    throw new Error("dedupeKey: unknown channel");
  }
  return `order:${i.orderId}:${i.seq}:${i.channel}`;
}

/**
 * Retries after the first send, so a message is sent at most `TOTAL_SENDS` (6) times: the first
 * send, then one retry per wait in `BACKOFF_MS` (1, 5, 15, 60 and 240 minutes). The plan lists five
 * waits and "five attempts"; all five waits can only be used with five retries after the first
 * send, so the first send is not counted in `MAX_ATTEMPTS`.
 */
export const MAX_ATTEMPTS = 5;
export const TOTAL_SENDS = MAX_ATTEMPTS + 1;
/** `BACKOFF_MS[n]` is the wait before retry number n + 1 (n = retries already made). */
export const BACKOFF_MS = [60_000, 300_000, 900_000, 3_600_000, 14_400_000] as const;
export const SEND_LEASE_MS = 60_000;
/** A message due this long after it was created is dead (`stale`): a late "shipped" is worse than none. */
export const STALE_AFTER_MS = 172_800_000;
/** Outbox rows expire after 90 days. */
export const OUTBOX_TTL_MS = 7_776_000_000;
export const NOTIFY_RATE = { limit: 10, windowMs: 3_600_000 } as const;
export const SEND_BATCH = 50;

/**
 * When to retry a failed send. `retriesMade` is the number of retries already made BEFORE the send
 * that just failed: the first send failing is `retryAt(0, now)` (1 minute), the fifth retry failing
 * is `retryAt(4, now)` (240 minutes), and a failure after that is `retryAt(5, now)` = null (dead).
 * A claim that increments `attempts` first (1 on the first send) must pass `attempts - 1`.
 */
export function retryAt(retriesMade: number, now: Date): Date | null {
  if (!Number.isInteger(retriesMade) || retriesMade < 0 || retriesMade >= MAX_ATTEMPTS) {
    return null;
  }
  const wait = BACKOFF_MS[retriesMade];
  return wait === undefined ? null : new Date(now.getTime() + wait);
}

/** The user's current value for a channel, only if that channel is verified. */
export function verifiedDestination(
  user: { phone?: string; phoneVerifiedAt?: Date; email?: string; emailVerifiedAt?: Date },
  channel: NotifyChannel,
): string | null {
  const [value, verifiedAt] =
    channel === "sms" ? [user.phone, user.phoneVerifiedAt] : [user.email, user.emailVerifiedAt];
  return value && verifiedAt ? value : null;
}

/** Longest courier tracking URL we keep (a tracking page URL is well under this). */
const TRACKING_URL_MAX = 256;

/** https only (the literal scheme), no userinfo. */
function isPlainHttps(u: string): boolean {
  if (!u.startsWith("https://")) return false;
  try {
    const url = new URL(u);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

/**
 * The shipping fields' rules, shared with the staff ship form (`admin/rules.ts` `ShipInput`, ruling
 * R1) so the two can't drift: N9 drops a refused value silently, which would strip the AWB or the
 * link from the customer's shipped message.
 */
export const COURIER_RE = /^[A-Za-z0-9 .&-]{1,30}$/;
export const AWB_RE = /^[A-Za-z0-9-]{4,30}$/;
/** The courier's tracking page: https (the literal scheme), no userinfo, at most 256 characters. */
export const trackingUrlSchema = z.url().max(TRACKING_URL_MAX).refine(isPlainHttps);

const NotifyVarsShape = z.strictObject({
  number: z.string().regex(/^AAR-\d{4}-\d{5,}$/),
  /** At most 60 characters: the longest the registered SMS link variable allows. */
  link: z.url().max(60),
  courier: z.string().regex(COURIER_RE).nullable(),
  awb: z.string().regex(AWB_RE).nullable(),
  trackingUrl: trackingUrlSchema.nullable(),
});
export type NotifyVars = z.infer<typeof NotifyVarsShape>;

const DEV_APP_URL = "http://localhost:3000";
/** Hosts an `http` `APP_URL` may name outside production (`URL.hostname` keeps IPv6 brackets). */
export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The whole message payload, strict: an extra key (say `items`) is a bug, not data to pass along.
 * Built per call with the configured `APP_URL` (never read at import), because `link` must be our
 * own order page: the same origin as `APP_URL` and exactly `/order/<number>`, and https. `http` is
 * accepted only when `production` is false (callers pass `isMockForbidden()`) and the `APP_URL`
 * host is loopback (`localhost`, `127.0.0.1`, `[::1]`), configured or the `http://localhost:3000`
 * fallback (`APP_URL` unset): the dev server and the e2e server (ruling, N9 fix round 1, amending
 * N1). Without `opts` the production rule applies. Production refuses a non-https `APP_URL` at
 * startup (`getDeps()`), so this never decides there. The courier's `trackingUrl` is the one
 * foreign URL, https only, and goes in email only.
 */
export function notifyVarsSchema(
  appUrl: string | undefined,
  opts: { production: boolean } = { production: true },
) {
  const base = new URL(appUrl ?? DEV_APP_URL);
  const localHttp =
    !opts.production && base.protocol === "http:" && LOOPBACK_HOSTS.has(base.hostname);
  return NotifyVarsShape.superRefine((v, ctx) => {
    let link: URL;
    try {
      link = new URL(v.link);
    } catch {
      return; // z.url() has already reported it
    }
    const schemeOk = link.protocol === "https:" || (localHttp && link.protocol === "http:");
    const ok =
      schemeOk &&
      link.origin === base.origin &&
      !link.username &&
      !link.password &&
      !link.search &&
      !link.hash &&
      link.pathname === `/order/${v.number}`;
    if (!ok)
      ctx.addIssue({ code: "custom", path: ["link"], message: "link must be our order page" });
  });
}

/**
 * `<APP_URL origin>/order/<number>`: a signed-in page, no token in the URL. Built from the origin
 * only, exactly as `notifyVarsSchema` checks it, so a path in `APP_URL` is ignored by both.
 */
export function orderLink(appUrl: string | undefined, number: string): string {
  return `${new URL(appUrl ?? DEV_APP_URL).origin}/order/${number}`;
}
