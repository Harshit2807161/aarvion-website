import { z } from "zod";
import { requireDevRoute } from "@/server/dev-only";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import { simulateFakePayment } from "@/server/providers/fake-payments";
import { GatewayError } from "@/server/providers/types";
import { assertSameOrigin } from "@/server/security/origin";

const Body = z.strictObject({
  gatewayOrderId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  outcome: z.enum(["captured", "failed"]),
});

const handle = withErrors(async (req) => {
  assertSameOrigin(req);
  const { gatewayOrderId, outcome } = await readJson(req, Body);
  try {
    return jsonResponse(await simulateFakePayment({ gatewayOrderId, outcome }));
  } catch (err) {
    if (err instanceof GatewayError && err.code === "not_found") {
      throw new HttpError(404, "not_found");
    }
    throw err;
  }
});

/**
 * Dev-only: `POST /dev/pay { gatewayOrderId, outcome }` pays (`captured`) or fails a fake gateway
 * order, as Checkout.js would, and answers `{ paymentId, signature }` for `/api/payments/verify`.
 * 404 for an unknown order; 400, 403 (Origin), 415 as every JSON route.
 */
export async function POST(req: Request): Promise<Response> {
  // Before the origin check, so a disallowed environment answers 404 to every request.
  requireDevRoute();
  return handle(req);
}
