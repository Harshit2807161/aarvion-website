import { connection } from "next/server";
import { requireStaff } from "@/server/admin/guard";
import { getOrderForStaff } from "@/server/admin/orders";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, withErrors } from "@/server/http";
import { numberParam } from "@/server/orders/http";

/**
 * `GET /api/admin/orders/[number]` (cap `orders.read`): 200 `{ order }` (a `StaffOrderView`) after
 * the `order.view` audit row is written (if that fails, 500 and no body); 404 `not_found` for a
 * malformed or unknown number; 401; 403.
 */
export const GET = withErrors(async (req, ctx: { params: Promise<{ number: string }> }) => {
  await connection();
  const staff = await requireStaff(req, "orders.read");
  const number = await numberParam(ctx);
  const order = await getOrderForStaff(number, staff, getDeps().now());
  if (!order) throw new HttpError(404, "not_found");
  return jsonResponse({ order });
});
