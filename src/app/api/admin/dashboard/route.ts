import { connection } from "next/server";
import { dashboardCounts } from "@/server/admin/orders";
import { requireStaff } from "@/server/admin/guard";
import { getDeps } from "@/server/deps";
import { jsonResponse, withErrors } from "@/server/http";

/** `GET /api/admin/dashboard` (cap `dashboard.read`): the counts, 200 `DashboardCounts`; 401; 403. */
export const GET = withErrors(async (req) => {
  await connection();
  await requireStaff(req, "dashboard.read");
  return jsonResponse(await dashboardCounts(getDeps().now()));
});
