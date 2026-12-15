import { limitStaff, requireStaff } from "@/server/admin/guard";
import { ResolveMismatchBody, resolveMismatch } from "@/server/admin/queues";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import { PAYMENT_RETRY_AFTER_SEC } from "@/server/orders/http";
import { assertSameOrigin } from "@/server/security/origin";

/**
 * `POST /api/admin/queues/mismatches/resolve` (a `ResolveMismatchBody`, cap `queues.act`):
 * 200 `{ ok: true }`; 400 `invalid_request` or `why_required`; 401; 403 (also a wrong Origin, and
 * `forbidden` for `no_refund_needed` by a non-admin); 404 `not_found` (no open mismatch of that
 * order and payment); 409 `not_refunded_at_gateway` | `already_resolved`; 429; 503
 * `gateway_unavailable` with `Retry-After` (nothing written). Writes one audit row, no order.
 */
export const POST = withErrors(async (req: Request) => {
  assertSameOrigin(req);
  const staff = await requireStaff(req, "queues.act");
  const now = getDeps().now();
  await limitStaff(staff, "mutate", now);
  const body = await readJson(req, ResolveMismatchBody);
  const res = await resolveMismatch({ body, staff, now });
  if (res.ok) return jsonResponse({ ok: true });
  switch (res.error) {
    case "not_found":
      throw new HttpError(404, "not_found");
    case "forbidden":
      throw new HttpError(403, "forbidden");
    case "why_required":
      throw new HttpError(400, "why_required");
    case "gateway_unavailable":
      throw new HttpError(503, "gateway_unavailable", PAYMENT_RETRY_AFTER_SEC);
    default:
      throw new HttpError(409, res.error);
  }
});
