import { ProviderError } from "./provider-error.ts";
import type { SmsProvider } from "./types.ts";

/**
 * `SMS_PROVIDER=none`: SMS is off. It is not a mock, so production may use it. Nothing should reach
 * it (`smsOffered()` gates every sender); a send that does is refused for good, never dropped
 * silently.
 */
export const noneSms: SmsProvider = {
  kind: "none",
  send: () => Promise.reject(new ProviderError("permanent", undefined, "sms_off")),
};
