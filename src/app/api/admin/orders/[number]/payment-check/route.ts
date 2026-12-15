import { limitStaff, requireStaff } from "@/server/admin/guard";
import { staffOrderBrief } from "@/server/admin/orders";
import { PaymentCheckBody, resolvePaymentCheck } from "@/server/admin/queues";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import { numberParam, PAYMENT_RETRY_AFTER_SEC } from "@/server/orders/http";
import { assertSameOrigin } from "@/server/security/origin";

/**
 * `POST /api/admin/orders/[number]/payment-check` (a `PaymentCheckBody`, cap `queues.act`): for an
 * unpaid order the cron blocked. 200 `{ outcome, order }` (`placed` | `already` | `refunding` |
 * `mismatch` | `released` | `cancelled`; `order` is `staffOrderBrief`, no address or contact); 400 for a body
 * that fails the schema (before any read); 401; 403 (also a wrong Origin); 404; 409
 * `{ error, order? }` (`stale`, `conflict`, `not_blocked`, `payment_captured`, `invalid_transition`); 429; 503
 * `gateway_unavailable` with `Retry-After` (nothing written).
 */
export const POST = withErrors(
  async (req: Request, ctx: { params: Promise<{ number: string }> }) => {
    assertSameOrigin(req);
    const staff = await requireStaff(req, "queues.act");
    const number = await numberParam(ctx);
    const now = getDeps().now();
    await limitStaff(staff, "mutate", now);
    const body = await readJson(req, PaymentCheckBody);
    const res = await resolvePaymentCheck({ number, body, staff, now });
    if (res.ok) return jsonResponse({ outcome: res.outcome, order: staffOrderBrief(res.order) });
    if (res.error === "not_found") throw new HttpError(404, "not_found");
    if (res.error === "gateway_unavailable") {
      throw new HttpError(503, "gateway_unavailable", PAYMENT_RETRY_AFTER_SEC);
    }
    return jsonResponse(
      { error: res.error, ...(res.order ? { order: staffOrderBrief(res.order) } : {}) },
      { status: 409 },
    );
  },
);
