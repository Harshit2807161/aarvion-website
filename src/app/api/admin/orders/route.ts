import { connection } from "next/server";
import { requireStaff } from "@/server/admin/guard";
import { listOrdersForStaff, StaffOrderFilter } from "@/server/admin/orders";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, withErrors } from "@/server/http";

/**
 * `GET /api/admin/orders?status&queue&number&method&after` (cap `orders.read`): 200 `{ rows, next }`,
 * 50 a page, oldest change first; 400 `invalid_request` for an unknown or malformed parameter or `invalid_cursor` for a bad `after`; 401; 403.
 */
export const GET = withErrors(async (req) => {
  await connection();
  await requireStaff(req, "orders.read");
  const parsed = StaffOrderFilter.safeParse(
    Object.fromEntries(new URL(req.url).searchParams.entries()),
  );
  if (!parsed.success) throw new HttpError(400, "invalid_request");
  return jsonResponse(await listOrdersForStaff(parsed.data, getDeps().now()));
});
