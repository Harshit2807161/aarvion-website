import { requireUser, sessionRefreshHeaders } from "@/server/auth/guards";
import { getDeps } from "@/server/deps";
import { jsonResponse, readJson, withErrors } from "@/server/http";
import {
  limitOrders,
  orderErrorResponse,
  orderViewFor,
  PAYMENT_RETRY_AFTER_SEC,
} from "@/server/orders/http";
import { VerifyBody, verifyCheckoutPayment, type VerifyError } from "@/server/orders/payment";
import { assertSameOrigin } from "@/server/security/origin";

const STATUS: Record<VerifyError, number> = {
  bad_signature: 400,
  not_found: 404,
  payment_not_captured: 409,
  payment_mismatch: 409,
  online_payments_disabled: 409,
  gateway_unavailable: 503,
};

/**
 * `POST /api/payments/verify` (a `VerifyBody`): the Razorpay checkout's success callback.
 *
 * - 200 `{ order: OrderView }`: the payment was applied now or before, or it landed on an order
 *   already cancelled and is being refunded (the order is answered as it is).
 * - 400 `bad_signature` (or `invalid_request`), 404 `not_found` (also another user's order),
 *   409 `payment_not_captured` / `payment_mismatch` / `online_payments_disabled` (the gateway is
 *   switched off; not retryable), 503 `gateway_unavailable` with
 *   `Retry-After`, 401, 403 (Origin), 415, 429 (`orders:user:<id>`, 60 an hour).
 *
 * The signature only triggers a fresh fetch of the payment (`capturePayment`); the amount and
 * status come from the gateway. Every response after the session is read carries
 * `sessionRefreshHeaders`. Nothing here logs the body; an error logs its name only.
 */
export const POST = withErrors(async (req) => {
  assertSameOrigin(req);
  const auth = await requireUser(req);
  const headers = sessionRefreshHeaders(auth);
  try {
    const now = getDeps().now();
    await limitOrders(auth, "mutate", now);
    const body = await readJson(req, VerifyBody);
    const res = await verifyCheckoutPayment({ user: auth.user, body, now });
    if (!res.ok) {
      if (res.error === "gateway_unavailable") {
        headers.set("Retry-After", String(PAYMENT_RETRY_AFTER_SEC));
        return jsonResponse(
          { error: res.error, retryAfterSec: PAYMENT_RETRY_AFTER_SEC },
          { status: 503, headers },
        );
      }
      return jsonResponse({ error: res.error }, { status: STATUS[res.error], headers });
    }
    return jsonResponse({ order: await orderViewFor(res.order, now, auth.user) }, { headers });
  } catch (err) {
    return orderErrorResponse(err, headers);
  }
});
