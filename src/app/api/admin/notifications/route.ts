import { connection } from "next/server";
import { z } from "zod";
import { requireStaff } from "@/server/admin/guard";
import { HttpError, jsonResponse, withErrors } from "@/server/http";
import { getDeps } from "@/server/deps";
import { listForStaff } from "@/server/notifications/staff";

const Query = z.strictObject({
  status: z.literal("dead"),
  after: z
    .string()
    .regex(/^[0-9a-f]{24}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

/**
 * `GET /api/admin/notifications?status=dead&after=<id>&limit=<1..100>` (capability `orders.read`):
 * the dead messages, newest first, 200 `{ rows, next }` of `StaffNotificationRow` (order number,
 * type, channel, error code, masked destination, resend state; never `vars` or a contact).
 */
export const GET = withErrors(async (req) => {
  await connection();
  await requireStaff(req, "orders.read");
  const url = new URL(req.url);
  const parsed = Query.safeParse({
    status: url.searchParams.get("status") ?? undefined,
    after: url.searchParams.get("after") ?? undefined,
    limit: url.searchParams.get("limit") ?? undefined,
  });
  if (!parsed.success) throw new HttpError(400, "invalid_request");
  return jsonResponse(await listForStaff({ ...parsed.data, now: getDeps().now() }));
});
