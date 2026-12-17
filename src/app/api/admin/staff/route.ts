import { connection } from "next/server";
import { requireStaff } from "@/server/admin/guard";
import { listStaff } from "@/server/admin/staff";
import { jsonResponse, withErrors } from "@/server/http";

/**
 * `GET /api/admin/staff` (capability `staff.read`: admin only): 200 `{ rows }` of `StaffRow` (id,
 * displayName, role, pharmacistRegNo, status, lastLoginAt), in the order they were added. No phone
 * or email: roles are granted from the command line (`pnpm staff`), never here.
 */
export const GET = withErrors(async (req) => {
  await connection();
  await requireStaff(req, "staff.read");
  return jsonResponse({ rows: await listStaff() });
});
