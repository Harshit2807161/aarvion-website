import { connection } from "next/server";
import { requireUser, sessionRefreshHeaders } from "@/server/auth/guards";
import { getDeps } from "@/server/deps";
import { jsonResponse, withErrors } from "@/server/http";
import { getCheckout } from "@/server/orders/checkout";
import { orderErrorResponse } from "@/server/orders/http";
import { onlinePaymentsEnabled } from "@/server/orders/payments-config";

/**
 * `GET /api/checkout`: the checkout page's model for the signed-in user (200 `CheckoutView`; 401),
 * `no-store`. Every response after the session is read carries `sessionRefreshHeaders`.
 */
export const GET = withErrors(async (req) => {
  await connection();
  const auth = await requireUser(req);
  const headers = sessionRefreshHeaders(auth);
  try {
    const view = await getCheckout(auth.user, getDeps().now(), {
      onlineEnabled: onlinePaymentsEnabled(),
    });
    return jsonResponse(view, { headers });
  } catch (err) {
    return orderErrorResponse(err, headers);
  }
});
