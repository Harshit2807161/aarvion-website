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
 * - a non-2xx status: `classifyHttp` (a 409 idempotency conflict is permanent: the key was already
 *   used, and a 403 unverified domain or 422 bad field is ours to fix);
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
      if (!res.ok) throw new ProviderError(classifyHttp(res.status), res.status);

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
