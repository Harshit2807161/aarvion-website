import { connection } from "next/server";
import { requireStaff } from "@/server/admin/guard";
import { HttpError, jsonResponse, withErrors } from "@/server/http";
import { listForOrderNumber } from "@/server/notifications/outbox";

const ORDER_NUMBER = /^AAR-\d{4}-\d{5,}$/;

/**
 * `GET /api/admin/orders/[number]/notifications` (capability `orders.read`): every message of the
 * order, any status, oldest first: 200 `{ rows }` of `StaffNotificationRow`. A malformed or unknown
 * number is 404 `not_found`.
 */
export const GET = withErrors(async (req, { params }: { params: Promise<{ number: string }> }) => {
  await connection();
  await requireStaff(req, "orders.read");
  const { number } = await params;
  const rows = ORDER_NUMBER.test(number) ? await listForOrderNumber(number) : null;
  if (!rows) throw new HttpError(404, "not_found");
  return jsonResponse({ rows });
});
