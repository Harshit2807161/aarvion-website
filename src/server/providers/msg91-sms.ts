import { z } from "zod";
import type { SmsTemplate } from "../notifications/rules.ts";
import { SMS_VAR_ORDER } from "../notifications/templates.ts";
import { ProviderError, classifyHttp } from "./provider-error.ts";
import type { SmsProvider } from "./types.ts";

const FLOW_URL = "https://control.msg91.com/api/v5/flow";
const TIMEOUT_MS = 10_000;
const INDIAN_MOBILE = /^\+91([6-9]\d{9})$/;

const replySchema = z.object({ type: z.enum(["success", "error"]), message: z.string() });

export type Msg91Config = {
  authKey: string;
  /** The DLT header, six capital letters. */
  senderId: string;
  /** MSG91 template id per logical template; a missing one makes that send `no_template`. */
  templates: Partial<Record<SmsTemplate, string>>;
  /** Injected in tests; the global `fetch` otherwise. */
  fetchImpl?: typeof fetch;
};

/** `AbortSignal.timeout` rejects with a TimeoutError; any other abort is an AbortError. */
function isTimeout(e: unknown): boolean {
  return e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
}

/** The vars must be exactly the template's variables, so nothing (say `mobiles`) is overwritten. */
function varsMatch(template: SmsTemplate, vars: Record<string, string>): boolean {
  const want = SMS_VAR_ORDER[template];
  const got = Object.keys(vars);
  return (
    got.length === want.length &&
    want.every((k) => typeof vars[k] === "string") &&
    got.every((k) => want.includes(k))
  );
}

/**
 * MSG91 Flow over plain `fetch` (no SDK), with a 10 s timeout. A send is one POST; MSG91 has no
 * idempotency key, so the sender treats SMS as at-most-once. Every failure is a `ProviderError`
 * with a fixed code: no response body, number, variable or key is ever carried or logged.
 * - bad input (`no_template`, `bad_recipient`, `bad_vars`): permanent, and no request is made;
 * - a connection failure: retryable `network` (very likely not sent: DNS or a refused connection
 *   never reached MSG91, though a reset can follow an accepted request);
 * - a timeout or abort: retryable `timeout` (MSG91 may have sent it: the sender treats it, and a
 *   502 or 504, as outcome unknown);
 * - a non-2xx status: `classifyHttp`;
 * - a 2xx with `type: "error"` or an unreadable body: permanent (the SMS may have gone, so it is
 *   never resent).
 */
export function createMsg91Sms(cfg: Msg91Config): SmsProvider {
  const fetchImpl = cfg.fetchImpl ?? fetch;
  return {
    kind: "msg91",
    async send({ to, templateId, vars }) {
      const id = cfg.templates[templateId];
      if (!id) throw new ProviderError("permanent", undefined, "no_template");
      const mobile = INDIAN_MOBILE.exec(to)?.[1];
      if (!mobile) throw new ProviderError("permanent", undefined, "bad_recipient");
      if (!varsMatch(templateId, vars)) throw new ProviderError("permanent", undefined, "bad_vars");

      let res: Response;
      try {
        res = await fetchImpl(FLOW_URL, {
          method: "POST",
          headers: {
            authkey: cfg.authKey,
            accept: "application/json",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            template_id: id,
            sender: cfg.senderId,
            short_url: "0",
            recipients: [{ mobiles: `91${mobile}`, ...vars }],
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
          cache: "no-store",
        });
      } catch (e) {
        // Both retryable, but `timeout` may have reached MSG91 (outcome unknown) while `network`
        // (DNS, refused or reset connection) was very likely not sent. Only the error's name is
        // read; nothing from the cause is kept.
        throw new ProviderError("retryable", undefined, isTimeout(e) ? "timeout" : "network");
      }
      if (!res.ok) throw new ProviderError(classifyHttp(res.status), res.status);

      let reply: z.infer<typeof replySchema> | undefined;
      try {
        reply = replySchema.safeParse(await res.json()).data;
      } catch {
        reply = undefined;
      }
      if (reply?.type !== "success") throw new ProviderError("permanent", res.status);
      return { providerMessageId: reply.message };
    },
  };
}
