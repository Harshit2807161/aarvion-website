import { z } from "zod";
import { isTestSender } from "../notifications/sendable.ts";
import { ProviderError, classifyHttp, fetchFailure } from "./provider-error.ts";
import type { EmailProvider } from "./types.ts";

const EMAILS_URL = "https://api.resend.com/emails";
const TIMEOUT_MS = 10_000;

const replySchema = z.object({ id: z.string().min(1) });

export type ResendConfig = {
  apiKey: string;
  /** `Name <local@domain>`; a `resend.dev` address is Resend's test sender (`testSender`). */
  from: string;
  replyTo: string | null;
  /** Injected in tests; the global `fetch` otherwise. */
  fetchImpl?: typeof fetch;
};

/**
 * Resend over plain `fetch` (no SDK), with a 10 s timeout: `POST /emails` with Bearer auth and,
 * when given, `Idempotency-Key` (Resend keeps keys for 24 h, so a retried send with the same key is
 * not delivered twice). Every failure is a `ProviderError` with a fixed code, never the body or the
 * recipient:
 * - a connection failure: retryable `network`; a timeout or abort: retryable `timeout`;
 * - a 409: permanent `idempotency_conflict`. It is not a failure of this email but a sign it has
 *   likely gone: the key is already in use by an earlier send (finished or in flight, or with a
 *   different body), so the sender records it as outcome unknown and never resends it;
 * - another non-2xx status: `classifyHttp` (a 403 unverified domain or a 422 bad field is
 *   permanent and ours to fix); the body is cancelled, never read;
 * - a 2xx without an id: permanent (it may have been accepted, so it is not resent).
 */
export function createResendEmail(
  cfg: ResendConfig,
): EmailProvider & { readonly kind: "resend"; readonly testSender: boolean } {
  const fetchImpl = cfg.fetchImpl ?? fetch;
  return {
    kind: "resend",
    testSender: isTestSender(cfg.from),
    async send({ to, subject, html, text, idempotencyKey }) {
      let res: Response;
      try {
        res = await fetchImpl(EMAILS_URL, {
          method: "POST",
          headers: {
            authorization: `Bearer ${cfg.apiKey}`,
            accept: "application/json",
            "content-type": "application/json",
            ...(idempotencyKey === undefined ? {} : { "idempotency-key": idempotencyKey }),
          },
          body: JSON.stringify({
            from: cfg.from,
            to: [to],
            subject,
            html,
            text,
            ...(cfg.replyTo === null ? {} : { reply_to: cfg.replyTo }),
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
          cache: "no-store",
        });
      } catch (e) {
        throw fetchFailure(e);
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {}); // never read, so the connection is released
        // 409: this idempotency key is already in use (an earlier send of this message, finished
        // or in flight), so the email has likely gone: the sender records it as outcome unknown.
        if (res.status === 409) throw new ProviderError("permanent", 409, "idempotency_conflict");
        throw new ProviderError(classifyHttp(res.status), res.status);
      }

      let id: string | undefined;
      try {
        id = replySchema.safeParse(await res.json()).data?.id;
      } catch {
        id = undefined;
      }
      if (id === undefined) throw new ProviderError("permanent", res.status);
      return { providerMessageId: id };
    },
  };
}
