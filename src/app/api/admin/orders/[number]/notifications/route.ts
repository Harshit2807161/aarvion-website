import { connection } from "next/server";
import { requireStaff } from "@/server/admin/guard";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, withErrors } from "@/server/http";
import { listForOrderNumber } from "@/server/notifications/staff";
import { numberParam } from "@/server/orders/http";

/**
 * `GET /api/admin/orders/[number]/notifications` (capability `orders.read`): every message of the
 * order, any status, oldest first: 200 `{ rows }` of `StaffNotificationRow`. A malformed or unknown
 * number is 404 `not_found`.
 */
export const GET = withErrors(async (req, ctx: { params: Promise<{ number: string }> }) => {
  await connection();
  await requireStaff(req, "orders.read");
  const number = await numberParam(ctx);
  const rows = await listForOrderNumber(number, getDeps().now());
  if (!rows) throw new HttpError(404, "not_found");
  return jsonResponse({ rows });
});
