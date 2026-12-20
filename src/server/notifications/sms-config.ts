import type { Channel } from "../auth/identifier.ts";
import { getEnv } from "../env.ts";
import { HttpError } from "../http.ts";

/**
 * Whether the store offers SMS: true unless `SMS_PROVIDER=none`, the launch mode where customers
 * and staff sign in by email only. The one place that decides it: the code routes refuse a phone,
 * the outbox queues no SMS, and pages read it on the server and pass it down as `smsOffered` (a
 * component never reads env). Static pages read it at build time, so a change needs a redeploy.
 * It never throws, like `onlinePaymentsOffered()`: an env that cannot be parsed reads as offered
 * (the schema's default), and `getDeps()` still refuses to serve with it.
 */
export function smsOffered(): boolean {
  try {
    return getEnv().SMS_PROVIDER !== "none";
  } catch {
    return true;
  }
}

/**
 * Refuses a phone code with 403 `phone_codes_off` while SMS is off. The four code functions (login
 * and link, send and verify) call it first, before the number is read, any limit is spent or
 * anything is written, so the answer is the same for every number and says nothing of accounts.
 */
export function assertCodesOffered(channel: Channel): void {
  if (channel === "phone" && !smsOffered()) throw new HttpError(403, "phone_codes_off");
}
