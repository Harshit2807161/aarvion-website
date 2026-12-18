import { connection } from "next/server";
import { listEnquiriesForStaff, StaffEnquiryFilter } from "@/server/admin/enquiries";
import { requireStaff } from "@/server/admin/guard";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, withErrors } from "@/server/http";

/**
 * `GET /api/admin/enquiries?status=new|handled&after=<id>` (cap `enquiries.read`: operations and
 * admin): 200 `{ rows, next }` (`StaffEnquiryRow`, the buyer's details included), 50 a page, newest
 * first, after the `enquiry.list` audit row is written (if that fails, 500 and no body); 400
 * `invalid_request` for an unknown or malformed parameter; 401; 403. `no-store`.
 */
export const GET = withErrors(async (req) => {
  await connection();
  const staff = await requireStaff(req, "enquiries.read");
  const parsed = StaffEnquiryFilter.safeParse(
    Object.fromEntries(new URL(req.url).searchParams.entries()),
  );
  if (!parsed.success) throw new HttpError(400, "invalid_request");
  return jsonResponse(await listEnquiriesForStaff(parsed.data, staff, getDeps().now()));
});
