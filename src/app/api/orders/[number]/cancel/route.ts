import { requireUser, sessionRefreshHeaders } from "@/server/auth/guards";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import { CancelBody, cancelOrderByCustomer } from "@/server/orders/customer";
import { limitOrders, numberParam, orderErrorResponse, orderViewFor } from "@/server/orders/http";
import { assertSameOrigin } from "@/server/security/origin";

/**
 * `POST /api/orders/[number]/cancel` (a `CancelBody`): 200 `{ order }`; 409 `not_cancellable`
 * (after packing, or cancelled by staff or the system); on an unpaid order whose payment checks are
 * blocked, 409 `payment_received` (Razorpay had captured it: the order is placed and paid) or
 * `payment_check_unavailable` (Razorpay could not be asked: nothing changed); a repeat of the customer's own cancel is 200 again or `conflict`; 404 `not_found` (also another user's order);
 * 400; 401; 403 (Origin); 429 (`orders:user:<id>`, 60 an hour, shared with re-order and pay).
 * The note is never logged. Every response after the session is read carries `sessionRefreshHeaders`.
 */
export const POST = withErrors(async (req, ctx: { params: Promise<{ number: string }> }) => {
  assertSameOrigin(req);
  const auth = await requireUser(req);
  const headers = sessionRefreshHeaders(auth);
  try {
    const number = await numberParam(ctx);
    const now = getDeps().now();
    await limitOrders(auth, "mutate", now);
    const body = await readJson(req, CancelBody);
    const res = await cancelOrderByCustomer({ user: auth.user, number, body, now });
    if (!res.ok) throw new HttpError(res.error === "not_found" ? 404 : 409, res.error);
    return jsonResponse({ order: await orderViewFor(res.order, now, auth.user) }, { headers });
  } catch (err) {
    return orderErrorResponse(err, headers);
  }
});
