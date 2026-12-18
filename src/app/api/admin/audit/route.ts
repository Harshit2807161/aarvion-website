import { connection } from "next/server";
import { AuditFilter, listAudit } from "@/server/admin/audit-view";
import { requireStaff } from "@/server/admin/guard";
import { HttpError, jsonResponse, withErrors } from "@/server/http";

/**
 * `GET /api/admin/audit?action&targetType&targetId&before` (capability `audit.read`: admin only):
 * 200 `{ rows, next }`, 50 rows a page, newest first; `next` is the `before` of the following
 * page (the last row's `<atMs>.<idHex>`). A query the filter does not accept (an unknown key or value) is 400 `invalid_request`.
 * Rows carry ids, codes and staff names only, never a customer's contact or name.
 */
export const GET = withErrors(async (req) => {
  await connection();
  await requireStaff(req, "audit.read");
  // Every query key goes to the strict filter, so an unknown one is refused.
  const parsed = AuditFilter.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) throw new HttpError(400, "invalid_request");
  return jsonResponse(await listAudit(parsed.data));
});
