import { requireStaff, limitStaff } from "@/server/admin/guard";
import { actOnOrder, staffOrderBrief, StaffOrderAction } from "@/server/admin/orders";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import { numberParam } from "@/server/orders/http";
import { assertSameOrigin } from "@/server/security/origin";

/**
 * `POST /api/admin/orders/[number]/actions` (a `StaffOrderAction`, cap `orders.act`): 200
 * `{ order, refund }`; 409 `{ error, order? }` (`stale`, `conflict`, `invalid_transition`, `use_cancel_unpaid` (a cancel of an unpaid order whose checks are blocked: use the queue's Cancel unpaid)); 404 `not_found`; 400 for a body that fails the schema (before any
 * order is read); 401; 403 (also a wrong Origin); 429 (`admin:user:<id>`). `order` is only
 * `{ number, status, rev, actions }` (`staffOrderBrief`): the address and the rest are served by
 * the audited detail read, so no answer here discloses them without an `order.view` row.
 * `cod_collected` is one of the actions. The ship fields, a note and an AWB are never logged.
 */
export const POST = withErrors(async (req, ctx: { params: Promise<{ number: string }> }) => {
  assertSameOrigin(req);
  const staff = await requireStaff(req, "orders.act");
  const number = await numberParam(ctx);
  const now = getDeps().now();
  await limitStaff(staff, "mutate", now);
  const body = await readJson(req, StaffOrderAction);
  const res = await actOnOrder({ number, body, staff, now });
  if (res.ok) {
    return jsonResponse({ order: staffOrderBrief(res.order), refund: res.refund });
  }
  if (res.error === "not_found") throw new HttpError(404, "not_found");
  return jsonResponse(
    {
      error: res.error,
      ...(res.order ? { order: staffOrderBrief(res.order) } : {}),
    },
    { status: 409 },
  );
});
