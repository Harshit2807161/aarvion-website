import { limitStaff, requireStaff } from "@/server/admin/guard";
import { staffOrderBrief } from "@/server/admin/orders";
import { RefundActionBody, resolveBlockedRefund } from "@/server/admin/queues";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import { numberParam, PAYMENT_RETRY_AFTER_SEC } from "@/server/orders/http";
import { assertSameOrigin } from "@/server/security/origin";

/**
 * `POST /api/admin/orders/[number]/refund` (a `RefundActionBody`, cap `queues.act`): for an order
 * whose refund the system blocked. 200 `{ order, refund }` (`order` is `staffOrderBrief`, no
 * address or contact; `refund` is the `executeRefund` outcome of a `retry`, null for
 * `mark_refunded`); 400 for a body that fails the schema (before any read) or `refund_id_required`;
 * 401; 403 (also a wrong Origin); 404; 409 `{ error, order? }` (`stale`, `conflict`, `not_blocked`,
 * `not_retryable`, `not_markable`, `not_refunded_at_gateway`, `refund_not_found`, `refund_not_processed`); 429; 503 `gateway_unavailable` with
 * `Retry-After` (nothing written).
 */
export const POST = withErrors(
  async (req: Request, ctx: { params: Promise<{ number: string }> }) => {
    assertSameOrigin(req);
    const staff = await requireStaff(req, "queues.act");
    const number = await numberParam(ctx);
    const now = getDeps().now();
    await limitStaff(staff, "mutate", now);
    const body = await readJson(req, RefundActionBody);
    const res = await resolveBlockedRefund({ number, body, staff, now });
    if (res.ok) return jsonResponse({ order: staffOrderBrief(res.order), refund: res.refund });
    if (res.error === "not_found") throw new HttpError(404, "not_found");
    if (res.error === "refund_id_required") throw new HttpError(400, "refund_id_required");
    if (res.error === "gateway_unavailable") {
      throw new HttpError(503, "gateway_unavailable", PAYMENT_RETRY_AFTER_SEC);
    }
    return jsonResponse(
      { error: res.error, ...(res.order ? { order: staffOrderBrief(res.order) } : {}) },
      { status: 409 },
    );
  },
);
