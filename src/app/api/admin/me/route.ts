import { connection } from "next/server";
import { requireStaff } from "@/server/admin/guard";
import { can, STAFF_CAPS } from "@/server/admin/permissions";
import { SESSION_POLICY } from "@/server/auth/sessions";
import { jsonResponse, withErrors } from "@/server/http";

/**
 * The signed-in staff member and what they may do, for the admin shell. Staff sessions get no
 * refresh header (their cookie has no `Max-Age`).
 */
export const GET = withErrors(async (req) => {
  await connection();
  const staff = await requireStaff(req, "dashboard.read");
  const caps = STAFF_CAPS.filter((cap) => can({ role: staff.role, staff: staff.user.staff }, cap));
  return jsonResponse({
    id: staff.user._id.toHexString(),
    displayName: staff.displayName,
    role: staff.role,
    caps,
    idleMs: SESSION_POLICY.staff.idleMs,
  });
});
