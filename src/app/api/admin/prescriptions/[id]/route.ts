import { ObjectId } from "mongodb";
import { connection } from "next/server";
import { requireStaff } from "@/server/admin/guard";
import { getRxForStaff } from "@/server/admin/rx-queue";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, withErrors } from "@/server/http";

const OBJECT_ID = /^[0-9a-f]{24}$/;

/**
 * `GET /api/admin/prescriptions/[id]` (capability `rx.read`): the staff view of one prescription
 * (`RxStaffView`: review, IST days, the orders on it with their lines). A malformed or unknown id
 * is the same 404 `not_found`. The file itself is the sibling `/file` route, which is audited.
 */
export const GET = withErrors(async (req, { params }: { params: Promise<{ id: string }> }) => {
  await connection();
  await requireStaff(req, "rx.read");
  const { id } = await params;
  const view = OBJECT_ID.test(id) ? await getRxForStaff(new ObjectId(id), getDeps().now()) : null;
  if (!view) throw new HttpError(404, "not_found");
  return jsonResponse(view);
});
