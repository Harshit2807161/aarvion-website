import { connection } from "next/server";
import { requireUser, sessionRefreshHeaders } from "@/server/auth/guards";
import { getDeps } from "@/server/deps";
import { jsonResponse, readJson, withErrors } from "@/server/http";
import {
  limitOrders,
  orderErrorResponse,
  orderViewFor,
  PAYMENT_RETRY_AFTER_SEC,
} from "@/server/orders/http";
import { findOrderForUser, listOrdersForUser, ORDER_LIST_LIMIT } from "@/server/orders/orders";
import { ensureGatewayOrder, PlaceOrderInput, placeOrder } from "@/server/orders/place";
import { toOrderSummary } from "@/server/orders/view";
import { assertSameOrigin } from "@/server/security/origin";

/**
 * `GET /api/orders`: 200 `{ orders: OrderSummary[], more: boolean }`, the signed-in user's orders
 * newest first (`ORDER_LIST_LIMIT`, 50, at most; `more` when older ones exist); 401. Every response after the session is read carries `sessionRefreshHeaders`.
 */
export const GET = withErrors(async (req) => {
  await connection();
  const auth = await requireUser(req);
  const headers = sessionRefreshHeaders(auth);
  try {
    const found = await listOrdersForUser(auth.user._id, ORDER_LIST_LIMIT + 1);
    const orders = found.slice(0, ORDER_LIST_LIMIT).map(toOrderSummary);
    return jsonResponse({ orders, more: found.length > ORDER_LIST_LIMIT }, { headers });
  } catch (err) {
    return orderErrorResponse(err, headers);
  }
});

/**
 * `POST /api/orders` (a `PlaceOrderInput`): places the order from the user's server cart.
 *
 * - 201 `{ order, payment }` for a new order, 200 the same for a replay of the idempotency key;
 *   `payment` is the gateway handoff of a prepaid order awaiting payment, else null.
 * - 409 `{ error, cart?, cartRev?, orderNumber? }`: `cart_changed` and `price_changed` carry the
 *   fresh cart and its `rev` (and `prepaidTotals`, its totals if paid online, while that is on); `earlier_order_paid` carries the number of the earlier unpaid order a
 *   gateway check just found paid (it took the cart); every other refusal is its `PlaceError` alone.
 * - 503 `gateway_unavailable` with `Retry-After`: a prepaid order exists but has no gateway order
 *   yet; sending the same body again replays it and retries the gateway.
 * - 400, 401, 403 (Origin), 415, 429 (`orders-place:user:<id>`, 20 an hour). Every request counts,
 *   a client's retry after a 503 included: the checkout's retry policy must allow for it.
 *
 * The amount is never taken from the body: `expectedPayablePaise` is only compared. Every response
 * after the session is read carries `sessionRefreshHeaders`. Nothing here logs ids of people or
 * addresses; an error logs its name only.
 */
export const POST = withErrors(async (req) => {
  assertSameOrigin(req);
  const auth = await requireUser(req);
  const headers = sessionRefreshHeaders(auth);
  try {
    const now = getDeps().now();
    await limitOrders(auth, "place", now);
    const input = await readJson(req, PlaceOrderInput);
    const placed = await placeOrder({ user: auth.user, input, now });
    if (!placed.ok) {
      const { error, cart, cartRev, prepaidTotals, orderNumber } = placed;
      const out = cart
        ? { error, cart, cartRev, prepaidTotals }
        : orderNumber
          ? { error, orderNumber }
          : { error };
      return jsonResponse(out, { status: 409, headers });
    }

    let { order } = placed;
    let payment = null;
    if (order.payment.method === "prepaid" && order.status === "pending_payment") {
      // A freshly read order: a copy from before a concurrent link would create a spare gateway order.
      order = (await findOrderForUser(order.number, order.userId)) ?? order;
      // A new order was just tried by placeOrder: with no gateway order stored, that attempt
      // failed, and a second would only double the wait. Only a replay retries the gateway.
      const retry = placed.replay || order.payment.gatewayOrderId !== null;
      const ensured = retry ? await ensureGatewayOrder(order, now) : null;
      if (ensured?.ok) {
        payment = ensured.handoff;
      } else if (ensured === null || ensured.error === "gateway_unavailable") {
        headers.set("Retry-After", String(PAYMENT_RETRY_AFTER_SEC));
        return jsonResponse(
          { error: "gateway_unavailable", retryAfterSec: PAYMENT_RETRY_AFTER_SEC },
          { status: 503, headers },
        );
      }
      // `not_payable`: the order left pending_payment since (paid or cancelled): answered as it is.
      order = (await findOrderForUser(order.number, order.userId)) ?? order;
    }
    const view = await orderViewFor(order, now, auth.user);
    return jsonResponse({ order: view, payment }, { status: placed.replay ? 200 : 201, headers });
  } catch (err) {
    return orderErrorResponse(err, headers);
  }
});
