import { ObjectId } from "mongodb";
import { MarkHandledBody, markEnquiryHandled } from "@/server/admin/enquiries";
import { limitStaff, requireStaff } from "@/server/admin/guard";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import { assertSameOrigin } from "@/server/security/origin";

/**
 * `POST /api/admin/enquiries/[id]/handled` `{ expectedRev }` (cap `enquiries.act`: operations and
 * admin): 200 `{ enquiry }`; 409 `{ error: "stale", enquiry }` when it changed since the screen read
 * it (or is already handled); 404 `not_found`; 400 for a bad body; 401; 403 (also a wrong Origin);
 * 429 (`admin:user:<id>`). The `enquiry.handled` audit row commits with the change.
 */
export const POST = withErrors(async (req, { params }: { params: Promise<{ id: string }> }) => {
  assertSameOrigin(req);
  const staff = await requireStaff(req, "enquiries.act");
  const { id } = await params;
  if (!/^[0-9a-f]{24}$/.test(id)) throw new HttpError(404, "not_found");
  const now = getDeps().now();
  await limitStaff(staff, "mutate", now);
  const { expectedRev } = await readJson(req, MarkHandledBody);
  const res = await markEnquiryHandled({ id: new ObjectId(id), expectedRev, staff, now });
  if (res.ok) return jsonResponse({ enquiry: res.enquiry });
  if (res.error === "not_found") throw new HttpError(404, "not_found");
  return jsonResponse({ error: "stale", enquiry: res.enquiry }, { status: 409 });
});
