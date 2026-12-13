import { getDeps, type Deps } from "../deps.ts";
import type { Identifier } from "./identifier.ts";
import { OTP_TTL_MS } from "./otp.ts";

/** What a code is for: signing in, or proving a phone or email before linking it to an account. */
export type OtpPurpose = "login" | "link";

const MINUTES = String(OTP_TTL_MS / 60_000);

const EMAIL_COPY: Record<OtpPurpose, { subject: string; noun: string }> = {
  login: { subject: "Your Aarvion login code", noun: "login code" },
  link: { subject: "Your Aarvion verification code", noun: "verification code" },
};

/**
 * Sends a one-time code by SMS or email. The SMS is N's DLT `otp` template for every purpose
 * (its text is fixed with the regulator); only the email copy says what the code is for. The
 * code is never logged here.
 *
 * Two ways to fail, kept apart on purpose: a provider configuration error from `getDeps` throws
 * synchronously, before anything is sent, and a send failure rejects the promise. A caller that
 * calls this outside its `try` and awaits the promise inside it keeps a misconfiguration a 500
 * (as before this was extracted) and turns only a failed send into `delivery_failed`.
 */
export function deliverOtp(id: Identifier, code: string, purpose: OtpPurpose): Promise<void> {
  return send(getDeps(), id, code, purpose);
}

// Async, so anything a provider throws (even synchronously) becomes a rejection.
async function send(deps: Deps, id: Identifier, code: string, purpose: OtpPurpose): Promise<void> {
  if (id.channel === "phone") {
    await deps.sms.send({ to: id.value, templateId: "otp", vars: { code, minutes: MINUTES } });
    return;
  }
  const { subject, noun } = EMAIL_COPY[purpose];
  const rest = `is your Aarvion ${noun}. It expires in ${MINUTES} minutes. Aarvion staff will never ask you for this code.`;
  await deps.email.send({
    to: id.value,
    subject,
    text: `${code} ${rest}`,
    html: `<p><strong>${code}</strong> ${rest}</p>`,
  });
}
