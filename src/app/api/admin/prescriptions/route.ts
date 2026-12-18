import { connection } from "next/server";
import { z } from "zod";
import { requireStaff } from "@/server/admin/guard";
import { listRxQueue } from "@/server/admin/rx-queue";
import { HttpError, jsonResponse, withErrors } from "@/server/http";
import { RX_STATUSES } from "@/server/prescriptions/review";

const Query = z.strictObject({
  status: z.enum(RX_STATUSES),
  // Its shape depends on the tab, so `listRxQueue` checks it (400 `invalid_cursor`).
  after: z.string().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

/**
 * `GET /api/admin/prescriptions?status=pending|approved|rejected&after=<cursor>&limit=<1..100>`
 * (capability `rx.read`): one page of the pharmacist's queue, 200 `{ rows, next }` (`listRxQueue`;
 * `next` is the following page's `after`: an id on the pending tab, `<reviewAtMs>.<idHex>` on a
 * decided one). 400 `invalid_request` for a bad parameter, `invalid_cursor` for a cursor of the
 * wrong shape. Rows carry the patient's name, so nothing is logged and operations are refused (403).
 */
export const GET = withErrors(async (req) => {
  await connection();
  await requireStaff(req, "rx.read");
  const url = new URL(req.url);
  const parsed = Query.safeParse({
    status: url.searchParams.get("status") ?? undefined,
    after: url.searchParams.get("after") ?? undefined,
    limit: url.searchParams.get("limit") ?? undefined,
  });
  if (!parsed.success) throw new HttpError(400, "invalid_request");
  return jsonResponse(await listRxQueue(parsed.data));
});
