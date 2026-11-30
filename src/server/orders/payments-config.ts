import { SITE_CONFIG } from "../../config/site.ts";
import { getEnv } from "../env.ts";
import { isMockForbidden } from "../providers/guard.ts";

/**
 * Whether a customer may pay online: a gateway exists (`PAYMENTS_PROVIDER` is not `none`), and
 * either the store is live (`SITE_CONFIG.onlinePayments`) or a preview or dev run asked for it
 * (`ONLINE_PAYMENTS_PREVIEW=1`, ignored wherever mocks are forbidden). Placement enforces it
 * (`online_payments_disabled`), and the checkout reads it, so it is a go-live gate, not just copy.
 */
export function onlinePaymentsEnabled(): boolean {
  const env = getEnv();
  if (env.PAYMENTS_PROVIDER === "none") return false;
  if (SITE_CONFIG.onlinePayments) return true;
  return env.ONLINE_PAYMENTS_PREVIEW === "1" && !isMockForbidden();
}
