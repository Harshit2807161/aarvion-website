import { SITE_CONFIG } from "../config/site.ts";
import {
  EnvError,
  getEnv,
  getSiteEnv,
  requireMsg91Config,
  requireResendConfig,
  type Env,
} from "./env.ts";
import { isMockForbidden } from "./providers/guard.ts";
import { createFakeGoogle } from "./providers/fake-google.ts";
import { createGoogle } from "./providers/google-identity.ts";
import { createFakePayments } from "./providers/fake-payments.ts";
import { createFileStore } from "./providers/file-store.ts";
import { mockEmail } from "./providers/mock-email.ts";
import { mockSms } from "./providers/mock-sms.ts";
import { createMsg91Sms } from "./providers/msg91-sms.ts";
import { createResendEmail } from "./providers/resend-email.ts";
import { isTestSender } from "./notifications/sendable.ts";
import { nonePayments } from "./providers/none-payments.ts";
import { noneSms } from "./providers/none-sms.ts";
import { createRazorpay } from "./providers/razorpay.ts";
import type { Deps, GoogleProvider, PaymentGateway, SmsProvider } from "./providers/types.ts";

export type { Deps } from "./providers/types.ts";
export { readOutbox, type OutboxMessage } from "./providers/outbox.ts";

let cached: Deps | undefined;
let overrides: Partial<Deps> = {};

const MOCKS_REFUSED =
  "Mock providers are not allowed in production: set SMS_PROVIDER, EMAIL_PROVIDER and PAYMENTS_PROVIDER to real providers, and unset GOOGLE_SIGN_IN_FAKE.";

const APP_URL_REFUSED =
  "APP_URL must be the site's https URL in production: order messages link to it";

const TEST_SENDER_REFUSED =
  "The Resend test sender is not allowed in production: verify a domain and set EMAIL_FROM";

/**
 * The gateway for PAYMENTS_PROVIDER. `fake` is a mock (refused where mocks are forbidden); `none`
 * is not, so production can run cash on delivery without a gateway; `razorpay` needs all three
 * keys, and a `rzp_test_` key is refused only on a live store (mocks forbidden and
 * `SITE_CONFIG.onlinePayments`), because test keys are fine on a COD-only production.
 */
export function createPaymentGateway(env: Env): PaymentGateway {
  switch (env.PAYMENTS_PROVIDER) {
    case "none":
      return nonePayments;
    case "fake":
      if (isMockForbidden()) throw new Error(MOCKS_REFUSED);
      return createFakePayments();
    case "razorpay": {
      for (const key of [
        "RAZORPAY_KEY_ID",
        "RAZORPAY_KEY_SECRET",
        "RAZORPAY_WEBHOOK_SECRET",
      ] as const) {
        if (!env[key]) throw new EnvError(`Missing required environment variable ${key}`);
      }
      const keyId = env.RAZORPAY_KEY_ID as string;
      if (keyId.startsWith("rzp_test_") && isMockForbidden() && SITE_CONFIG.onlinePayments) {
        throw new Error("RAZORPAY_KEY_ID is a test key, which a live store must not use.");
      }
      return createRazorpay(env);
    }
  }
}

/** Google sign-in: real with both credentials, the fake when asked for (never in production), else off. */
function createGoogleProvider(env: Env): GoogleProvider | null {
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret } = env;
  if (clientId && clientSecret) return createGoogle({ clientId, clientSecret });
  return env.GOOGLE_SIGN_IN_FAKE === "1" ? createFakeGoogle() : null;
}

/** The SMS provider for SMS_PROVIDER. `none` is not a mock: production may run with SMS off. */
function createSms(env: Env): SmsProvider {
  switch (env.SMS_PROVIDER) {
    case "none":
      return noneSms;
    case "msg91":
      return createMsg91Sms(requireMsg91Config(env));
    case "mock":
      return mockSms;
  }
}

function build(): Deps {
  const env = getEnv();
  // The file store is not in this eager check: it resolves on first use and refuses dev stores
  // there (providers/file-store.ts), so a mis-set FILE_STORE cannot fail every route.
  const usesMocks =
    env.SMS_PROVIDER === "mock" ||
    env.EMAIL_PROVIDER === "mock" ||
    env.PAYMENTS_PROVIDER === "fake" ||
    env.GOOGLE_SIGN_IN_FAKE === "1";
  if (usesMocks && isMockForbidden()) {
    throw new Error(MOCKS_REFUSED);
  }

  // Order messages link to `APP_URL` (`notifyVarsSchema`): where production rules apply it must be
  // https, refused here, before any order, never at enqueue (ruling, N9 fix round 1). Outside them
  // an http loopback URL (the dev and e2e servers) is fine. `getSiteEnv` throws its own error for
  // a missing or non-https value on VERCEL_ENV=production.
  if (isMockForbidden()) {
    const { appUrl } = getSiteEnv();
    if (appUrl === undefined || !URL.canParse(appUrl) || new URL(appUrl).protocol !== "https:") {
      throw new EnvError(APP_URL_REFUSED);
    }
  }

  const sms = createSms(env);
  let email = mockEmail;
  if (env.EMAIL_PROVIDER === "resend") {
    const cfg = requireResendConfig(env);
    // resend.dev delivers only to the Resend account owner: as unusable in production as a mock.
    if (isMockForbidden() && isTestSender(cfg.from)) throw new Error(TEST_SENDER_REFUSED);
    email = createResendEmail(cfg);
  }
  return {
    google: createGoogleProvider(env),
    sms,
    email,
    payments: createPaymentGateway(env),
    files: createFileStore(env),
    now: () => new Date(),
  };
}

export function getDeps(): Deps {
  cached ??= build();
  return { ...cached, ...overrides };
}

export function setDepsForTests(partial: Partial<Deps>): void {
  overrides = { ...overrides, ...partial };
}

export function resetDepsForTests(): void {
  cached = undefined;
  overrides = {};
}
