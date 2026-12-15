import { unstable_rethrow } from "next/navigation";
import type { AuthContext } from "../auth/guards.ts";
import { EnvError } from "../env.ts";
import { HttpError, jsonResponse } from "../http.ts";
import { getRxForUser } from "../prescriptions/prescriptions.ts";
import { rxView } from "../prescriptions/review.ts";
import { hitRateLimit } from "../security/rate-limit.ts";
import type { OrderDoc } from "./orders.ts";
import { onlinePaymentsEnabled } from "./payments-config.ts";
import { toOrderView, type NotifyUser, type OrderView } from "./view.ts";
import { log } from "../log.ts";

/** The shared edges of the customer order routes (O8 `POST /api/orders`; O10 and O11 reuse them). */

/** `Retry-After` of a 503 `gateway_unavailable`: the client may resend the same request. */
export const PAYMENT_RETRY_AFTER_SEC = 5;

const HOUR_MS = 60 * 60_000;
const LIMITS = {
  /** Placements: `orders-place:user:<id>`, 20 an hour. */
  place: { prefix: "orders-place", limit: 20 },
  /** Cancel, re-order, pay and verify share this one: `orders:user:<id>`, 60 an hour. */
  mutate: { prefix: "orders", limit: 60 },
} as const;

/** Counts one hit against the user's order limit; over it is 429 `rate_limited` with `Retry-After`. */
export async function limitOrders(
  auth: AuthContext,
  kind: keyof typeof LIMITS,
  now: Date,
): Promise<void> {
  const { prefix, limit } = LIMITS[kind];
  const res = await hitRateLimit({
    key: `${prefix}:user:${auth.user._id.toHexString()}`,
    limit,
    windowMs: HOUR_MS,
    now,
  });
  if (!res.allowed) throw new HttpError(429, "rate_limited", res.retryAfterSec);
}

const ORDER_NUMBER = /^AAR-\d{4}-\d{5,}$/;

/** The `[number]` of a dynamic route, or 404 `not_found` (the same answer as another user's order). */
export async function numberParam(ctx: { params: Promise<{ number: string }> }): Promise<string> {
  const { number } = await ctx.params;
  if (!ORDER_NUMBER.test(number)) throw new HttpError(404, "not_found");
  return number;
}

/**
 * The response for an error caught after the session was read, so that it still carries
 * `headers` (`sessionRefreshHeaders`: the session already slid, so the cookie must too). Next's
 * control flow is rethrown. Only the error name is logged.
 */
export function orderErrorResponse(err: unknown, headers: Headers): Response {
  unstable_rethrow(err);
  if (err instanceof HttpError) {
    if (err.retryAfterSec !== undefined) headers.set("Retry-After", String(err.retryAfterSec));
    const body =
      err.retryAfterSec !== undefined
        ? { error: err.code, retryAfterSec: err.retryAfterSec }
        : { error: err.code };
    return jsonResponse(body, { status: err.status, headers });
  }
  log.error("route error", err);
  if (err instanceof EnvError) {
    return jsonResponse({ error: "server_misconfigured" }, { status: 500, headers });
  }
  return jsonResponse({ error: "internal_error" }, { status: 500, headers });
}

/**
 * The customer's view of one of their own orders. The Rx is read with the owner in the filter;
 * `user` is the signed-in customer (`auth.user`), whose verified channels become `notify`.
 */
export async function orderViewFor(
  order: OrderDoc,
  now: Date,
  user: NotifyUser,
): Promise<OrderView> {
  const doc = order.rxId ? await getRxForUser(order.rxId, order.userId) : null;
  return toOrderView(order, doc ? rxView(doc, now) : null, now, onlinePaymentsEnabled(), user);
}
