import { ObjectId } from "mongodb";
import { requireStaff, limitStaff } from "@/server/admin/guard";
import { decideRx, RxDecisionBody } from "@/server/admin/rx-review";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import { log } from "@/server/log";
import { isUnknownCommit } from "@/server/prescriptions/upload";
import { assertSameOrigin } from "@/server/security/origin";

const OBJECT_ID = /^[0-9a-f]{24}$/;
const UNCONFIRMED_RETRY_SEC = 5;

/**
 * `POST /api/admin/prescriptions/[id]/decision` (`RxDecisionBody`). The guard is `rx.read`, not
 * `rx.decide` (ruling R5): a staff member without a registration number gets `decideRx`'s own 403
 * `pharmacist_reg_required`, which the page words. 200 `{ status, revoked, cascade }`; 404
 * `not_found`; 409 `decision_conflict` (the Rx is no longer in the body's `from` status: a stale screen or
 * another decision won) or `already_reviewed` (the conditional write missed after the check); 400 with the
 * review refusal (`rx_date_in_future`, `rx_outdated`, ...); 403 `pharmacist_reg_required`; 503
 * `decision_unconfirmed` (retryable) when the commit's outcome is unknown: the decision may have
 * landed, and a resend is safe (409 `decision_conflict` if it did). Ids only are logged.
 */
export const POST = withErrors(async (req, { params }: { params: Promise<{ id: string }> }) => {
  assertSameOrigin(req);
  const staff = await requireStaff(req, "rx.read");
  const { id } = await params;
  if (!OBJECT_ID.test(id)) throw new HttpError(404, "not_found");
  const now = getDeps().now();
  await limitStaff(staff, "mutate", now);
  const body = await readJson(req, RxDecisionBody);

  let result;
  try {
    result = await decideRx({ rxId: new ObjectId(id), body, staff, now });
  } catch (e) {
    if (!isUnknownCommit(e)) throw e;
    log.error("rx decision commit unknown", e);
    return jsonResponse(
      { error: "decision_unconfirmed", retryable: true, retryAfterSec: UNCONFIRMED_RETRY_SEC },
      { status: 503, headers: { "Retry-After": String(UNCONFIRMED_RETRY_SEC) } },
    );
  }
  if (result.ok) {
    return jsonResponse({
      status: result.status,
      revoked: result.revoked,
      cascade: result.cascade,
    });
  }
  switch (result.error) {
    case "not_found":
      throw new HttpError(404, "not_found");
    case "already_reviewed":
    case "decision_conflict":
      throw new HttpError(409, result.error);
    case "pharmacist_reg_required":
      throw new HttpError(403, "pharmacist_reg_required");
    default:
      throw new HttpError(400, result.error);
  }
});
