import { requireStaff, limitStaff } from "@/server/admin/guard";
import { staffOrderBrief } from "@/server/admin/orders";
import { actOnReturn, returnBrief, ReturnBody } from "@/server/admin/returns";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import type { OrderDoc } from "@/server/orders/orders";
import { numberParam } from "@/server/orders/http";
import { assertSameOrigin } from "@/server/security/origin";

/**
 * `POST /api/admin/orders/[number]/return` (a `ReturnBody`, cap `returns.act`): 200
 * `{ order, refund }` (`refund` is the refund outcome of an approved prepaid return, else null);
 * 409 `{ error, order? }` (`stale`, `not_delivered`, `return_exists`, `no_open_return`,
 * `window_closed`, `reported_before_delivery`, `reported_in_future`, `not_refundable`,
 * `not_settleable`, `customer_erased` (the customer was erased, H16 m13)); the actions are `open`, `approve`, `reject` and `settle` (the cash-back of
 * an approved COD return handed back; repeating it is a 200 no-op); 404 `not_found`; 400 for a
 * body that fails the schema (before any order is read); 401; 403 (also a wrong Origin); 429
 * (`admin:user:<id>`). `order` is `{ number, status, rev, actions, return }` (`return` is
 * `{ status, settlement, settled }`: no note, no staff id). The note is never logged.
 */
export const POST = withErrors(async (req, ctx: { params: Promise<{ number: string }> }) => {
  assertSameOrigin(req);
  const staff = await requireStaff(req, "returns.act");
  const number = await numberParam(ctx);
  const now = getDeps().now();
  await limitStaff(staff, "mutate", now);
  const body = await readJson(req, ReturnBody);
  const res = await actOnReturn({ number, body, staff, now });
  const brief = (o: OrderDoc) => ({ ...staffOrderBrief(o), return: returnBrief(o) });
  if (res.ok) return jsonResponse({ order: brief(res.order), refund: res.refund });
  if (res.error === "not_found") throw new HttpError(404, "not_found");
  return jsonResponse(
    { error: res.error, ...(res.order ? { order: brief(res.order) } : {}) },
    { status: 409 },
  );
});
