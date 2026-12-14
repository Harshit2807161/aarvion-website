import { connection } from "next/server";
import { requireUser, sessionRefreshHeaders } from "@/server/auth/guards";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, withErrors } from "@/server/http";
import { numberParam, orderErrorResponse, orderViewFor } from "@/server/orders/http";
import { findOrderForUser } from "@/server/orders/orders";

/**
 * `GET /api/orders/[number]`: 200 `{ order: OrderView }` for the user's own order; 404 `not_found`
 * for a missing, malformed or another user's number alike; 401. Every response after the session
 * is read carries `sessionRefreshHeaders`.
 */
export const GET = withErrors(async (req, ctx: { params: Promise<{ number: string }> }) => {
  await connection();
  const auth = await requireUser(req);
  const headers = sessionRefreshHeaders(auth);
  try {
    const number = await numberParam(ctx);
    const now = getDeps().now();
    const order = await findOrderForUser(number, auth.user._id);
    if (!order) throw new HttpError(404, "not_found");
    return jsonResponse({ order: await orderViewFor(order, now, auth.user) }, { headers });
  } catch (err) {
    return orderErrorResponse(err, headers);
  }
});
