import { requireUser, sessionRefreshHeaders } from "@/server/auth/guards";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, withErrors } from "@/server/http";
import {
  limitOrders,
  numberParam,
  orderErrorResponse,
  PAYMENT_RETRY_AFTER_SEC,
} from "@/server/orders/http";
import { findOrderForUser } from "@/server/orders/orders";
import { onlinePaymentsEnabled } from "@/server/orders/payments-config";
import { ensureGatewayOrder } from "@/server/orders/place";
import { assertSameOrigin } from "@/server/security/origin";

type Ctx = { params: Promise<{ number: string }> };

/**
 * `POST /api/orders/[number]/pay` (no body): pay again for one of the user's own prepaid orders
 * still awaiting payment (the checkout closed, the payment failed, the tab was lost).
 *
 * - 200 `GatewayHandoff` `{ gatewayOrderId, amountPaise, keyId, number }`: the order's stored
 *   gateway order, or one created now and linked (`ensureGatewayOrder`, on a fresh read).
 * - 409 `not_payable`: not a prepaid `pending_payment` order, or online payments are off.
 * - 503 `gateway_unavailable` with `Retry-After`; 404 `not_found` (also another user's order or a
 *   malformed number); 401; 403 (Origin); 429 (`orders:user:<id>`, 60 an hour).
 *
 * Every response after the session is read carries `sessionRefreshHeaders`; an error logs its
 * name only.
 */
export const POST = withErrors(async (req, ctx: Ctx) => {
  assertSameOrigin(req);
  const auth = await requireUser(req);
  const headers = sessionRefreshHeaders(auth);
  try {
    const now = getDeps().now();
    const number = await numberParam(ctx);
    await limitOrders(auth, "mutate", now);
    const order = await findOrderForUser(number, auth.user._id);
    if (!order) throw new HttpError(404, "not_found");
    const res = onlinePaymentsEnabled()
      ? await ensureGatewayOrder(order, now)
      : ({ ok: false, error: "not_payable" } as const);
    if (res.ok) return jsonResponse(res.handoff, { headers });
    if (res.error === "not_payable") {
      return jsonResponse({ error: res.error }, { status: 409, headers });
    }
    headers.set("Retry-After", String(PAYMENT_RETRY_AFTER_SEC));
    return jsonResponse(
      { error: res.error, retryAfterSec: PAYMENT_RETRY_AFTER_SEC },
      { status: 503, headers },
    );
  } catch (err) {
    return orderErrorResponse(err, headers);
  }
});
