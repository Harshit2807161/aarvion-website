import { requireUser, sessionRefreshHeaders } from "@/server/auth/guards";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, withErrors } from "@/server/http";
import { reorder } from "@/server/orders/customer";
import { limitOrders, numberParam, orderErrorResponse } from "@/server/orders/http";
import { assertSameOrigin } from "@/server/security/origin";

/**
 * `POST /api/orders/[number]/reorder`: merges the order's lines into the cart (the guest-merge
 * rule). 200 `CartView & { trimmed }` (`removed` lists retired products); 404 `not_found` (also
 * another user's order); 401; 403 (Origin); 429 (`orders:user:<id>`, 60 an hour). Every response
 * after the session is read carries `sessionRefreshHeaders`.
 */
export const POST = withErrors(async (req, ctx: { params: Promise<{ number: string }> }) => {
  assertSameOrigin(req);
  const auth = await requireUser(req);
  const headers = sessionRefreshHeaders(auth);
  try {
    const number = await numberParam(ctx);
    const now = getDeps().now();
    await limitOrders(auth, "mutate", now);
    const res = await reorder({ user: auth.user, number, now });
    if (!res.ok) throw new HttpError(404, res.error);
    return jsonResponse(res.cart, { headers });
  } catch (err) {
    return orderErrorResponse(err, headers);
  }
});
