/**
 * The production gate (Phase H, H4): refuses a production build and a production boot whose
 * configuration is unsafe or incomplete. It runs twice with the same rules:
 * - at build time, from `scripts/vercel-build-gate.ts` (`pnpm vercel-build`, before `next build`);
 * - at boot, from `register()` in `src/instrumentation.ts`, so an env changed after the build (or a
 *   build that skipped the gate) still cannot serve.
 *
 * It checks only when `VERCEL_ENV === "production"`: CI, the e2e build (`ALLOW_MOCKS_IN_PROD_BUILD=1`,
 * no `VERCEL_ENV`), the dev server and Previews are untouched. It only adds refusals: the runtime
 * guards (`isMockForbidden()`, `getDeps()`'s https `APP_URL` check from N9, the file store's
 * refusals) stay as they are, and this gate makes the same mistakes loud at deploy time instead.
 *
 * A message names keys and rules, never a value: Vercel build logs are visible to the team, and a
 * pasted secret must not end up there. Every import is relative with a `.ts` extension and free of
 * parameter properties and enums, so plain `node --experimental-strip-types` can load it.
 */
import { PENDING_ROUTES } from "../config/routes.ts";
import { pendingLegalFields, SITE_CONFIG } from "../config/site.ts";
import { envProblemKeys, envValueValid, isValidBackupKey, type Env as ParsedEnv } from "./env.ts";
import { isTestSender } from "./notifications/sendable.ts";
import { PRODUCTION_DB_NAME, uriDatabase } from "./providers/guard.ts";

type Env = Record<string, string | undefined>;

export type GateProblem = { key: string; message: string };

export type GateContext = {
  pendingRoutes?: readonly string[];
  legalPending?: readonly string[];
  onlinePayments?: boolean;
};

/** Secrets that must be long enough to resist guessing (`openssl rand -hex 32` gives 64). */
const MIN_SECRET_LENGTH = 32;

const set = (v: string | undefined): v is string => v !== undefined && v.trim() !== "";

/** A loopback or local-only host: a production URL on one points customers at their own machine. */
function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "[::1]" ||
    host === "[::]" ||
    host === "0.0.0.0" ||
    /^127\.\d+\.\d+\.\d+$/.test(host) ||
    // IPv4-mapped loopback or 0.0.0.0: URL normalises [::ffff:127.0.0.1] to [::ffff:7f00:1].
    /^\[::ffff:(7f[0-9a-f]{2}:[0-9a-f]{1,4}|0:0)\]$/.test(host)
  );
}

function appUrlOk(raw: string | undefined): boolean {
  if (!set(raw) || !URL.canParse(raw.trim())) return false;
  const url = new URL(raw.trim());
  return url.protocol === "https:" && !isLocalHost(url.hostname);
}

/** Set, and valid under `getEnv()`'s own schema rule for the key (the MSG91 template map included). */
const validSet = (env: Env, key: keyof ParsedEnv) => set(env[key]) && envValueValid(key, env[key]);

/**
 * Every problem with a production configuration, in the plan's Business-values order (then the
 * H1 carry, `NODE_ENV`). `[]` unless `env.VERCEL_ENV === "production"`. `ctx` defaults to the real
 * config: `PENDING_ROUTES`, `pendingLegalFields()` and `SITE_CONFIG.onlinePayments`.
 */
export function productionGateProblems(env: Env, ctx: GateContext = {}): GateProblem[] {
  if (env.VERCEL_ENV !== "production") return [];
  const pendingRoutes = ctx.pendingRoutes ?? PENDING_ROUTES;
  const legalPending = ctx.legalPending ?? pendingLegalFields();
  const onlinePayments = ctx.onlinePayments ?? SITE_CONFIG.onlinePayments;

  const problems: GateProblem[] = [];
  // Every message starts with its key and states the rule; none ever contains a value.
  const refuse = (key: string, rule: string) => problems.push({ key, message: `${key} ${rule}` });

  if (pendingRoutes.length > 0) {
    refuse("PENDING_ROUTES", `(src/config/routes.ts) still lists ${pendingRoutes.join(", ")}.`);
  }
  if (!appUrlOk(env.APP_URL)) {
    refuse("APP_URL", "must be the public https URL, not a loopback or .localhost host.");
  }
  if (!set(env.MONGODB_URI)) refuse("MONGODB_URI", "must be set.");
  const uriDb = uriDatabase(env.MONGODB_URI);
  if (env.MONGODB_DB !== PRODUCTION_DB_NAME || (uriDb && uriDb !== PRODUCTION_DB_NAME)) {
    refuse("MONGODB_DB", `must be ${PRODUCTION_DB_NAME}, and so must a MONGODB_URI path database.`);
  }
  for (const key of ["CRON_SECRET", "OTP_PEPPER"]) {
    const short = (env[key]?.trim().length ?? 0) < MIN_SECRET_LENGTH;
    if (short) refuse(key, `must be set to at least ${MIN_SECRET_LENGTH} characters.`);
  }
  // `none` launches with email sign-in only, so Resend below is then the only way in.
  if (env.SMS_PROVIDER !== "msg91" && env.SMS_PROVIDER !== "none") {
    refuse("SMS_PROVIDER", "must be msg91, or none (SMS off), in production.");
  }
  if (env.EMAIL_PROVIDER !== "resend") refuse("EMAIL_PROVIDER", "must be resend in production.");
  if (env.PAYMENTS_PROVIDER !== "razorpay" && env.PAYMENTS_PROVIDER !== "none") {
    refuse("PAYMENTS_PROVIDER", "must be razorpay or none in production.");
  } else if (env.PAYMENTS_PROVIDER === "none" && onlinePayments) {
    // H16 m1: the footer and terms would promise UPI, cards and netbanking checkout never offers.
    refuse("PAYMENTS_PROVIDER", "must be razorpay while SITE_CONFIG.onlinePayments is on.");
  }
  // Both or neither: one alone would ship a sign-in that cannot work, or hide it by mistake.
  const google = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"] as const;
  if (google.some((key) => set(env[key]))) {
    for (const key of google) {
      if (!validSet(env, key)) {
        refuse(
          key,
          "must be valid when Google sign-in is on (set both Google values, or neither).",
        );
      }
    }
  }
  for (const key of [
    "ALLOW_MOCKS_IN_PROD_BUILD",
    "ONLINE_PAYMENTS_PREVIEW",
    "GOOGLE_SIGN_IN_FAKE",
  ]) {
    if (set(env[key])) refuse(key, "must be unset in production (a Preview-only switch).");
  }
  if (env.PAYMENTS_PROVIDER === "razorpay") {
    const keyId = env.RAZORPAY_KEY_ID;
    if (!set(keyId) || !/^rzp_(test|live)_[A-Za-z0-9]+$/.test(keyId)) {
      refuse("RAZORPAY_KEY_ID", "must be a Razorpay key id with razorpay.");
    } else if (keyId.startsWith("rzp_test_") && onlinePayments) {
      refuse("RAZORPAY_KEY_ID", "must be a live key while SITE_CONFIG.onlinePayments is on.");
    }
    for (const key of ["RAZORPAY_KEY_SECRET", "RAZORPAY_WEBHOOK_SECRET"]) {
      if (!set(env[key])) refuse(key, "must be set with razorpay.");
    }
  }
  // Fix round 1 (M2 ruling): each provider's credentials, validated as `getEnv()` would.
  if (env.SMS_PROVIDER === "msg91") {
    if (!validSet(env, "MSG91_AUTH_KEY")) refuse("MSG91_AUTH_KEY", "must be set (16+ characters).");
    if (!validSet(env, "MSG91_SENDER_ID")) {
      refuse("MSG91_SENDER_ID", "must be the six capital letters of the DLT header.");
    }
    if (!validSet(env, "MSG91_TEMPLATES")) {
      refuse("MSG91_TEMPLATES", "must be a valid JSON map of template ids, with otp.");
    }
  }
  if (env.EMAIL_PROVIDER === "resend") {
    if (!validSet(env, "RESEND_API_KEY")) refuse("RESEND_API_KEY", "must be a Resend API key.");
    if (!validSet(env, "EMAIL_FROM") || isTestSender(env.EMAIL_FROM as string)) {
      refuse("EMAIL_FROM", "must be Name <address> on a verified domain, not Resend's test one.");
    }
  }
  // B1: bulk-order enquiries are emailed here; without it they would be stored and never seen.
  if (!validSet(env, "ENQUIRY_INBOX")) {
    refuse("ENQUIRY_INBOX", "must be the email address that receives bulk-order enquiries.");
  }
  if (env.FILE_STORE !== "blob") refuse("FILE_STORE", "must be blob (dev stores do not persist).");
  if (!set(env.BLOB_READ_WRITE_TOKEN)) {
    refuse("BLOB_READ_WRITE_TOKEN", "must be set (connect the private Blob store).");
  }
  // The hourly backup does nothing without its key, and Atlas Flex keeps one snapshot a day.
  if (!isValidBackupKey(env.BACKUP_KEY)) {
    refuse("BACKUP_KEY", "must be 32 bytes in base64 (openssl rand -base64 32).");
  }
  if (!set(env.BACKUP_BLOB_READ_WRITE_TOKEN)) {
    refuse("BACKUP_BLOB_READ_WRITE_TOKEN", "must be set (connect the private backup Blob store).");
  }
  // @vercel/blob logs its requests when either variable contains "blob" (its own `includes` check).
  for (const key of ["DEBUG", "NEXT_PUBLIC_DEBUG"]) {
    if (env[key]?.includes("blob")) refuse(key, "must not turn on the Blob SDK's debug logging.");
  }
  if (legalPending.length > 0) {
    refuse(
      "SITE_CONFIG",
      `(src/config/site.ts) has pending legal fields: ${legalPending.join(", ")}.`,
    );
  }
  // H1 carry: next.config adds 'unsafe-eval' and ws: to the CSP when NODE_ENV is development, on
  // NODE_ENV alone. A production deploy must never be built or served with that relaxation.
  if (env.NODE_ENV === "development") {
    refuse("NODE_ENV", "must not be development in production (dev CSP relaxations).");
  }
  // H16 I1: every other key `getEnv()` would refuse (EMAIL_REPLY_TO=support, a short
  // FAKE_PAYMENTS_SECRET, an unknown NODE_ENV). Without this the deploy passes the gate, then every
  // `getEnv()` caller answers 500 and /api/health answers 503. Keys only, never the value.
  const named = new Set(problems.map((p) => p.key));
  for (const key of envProblemKeys(env)) {
    if (!named.has(key)) refuse(key, "is refused by the env schema (src/server/env.ts).");
  }
  return problems;
}

/** Thrown at boot when production is misconfigured. The message names keys and rules only. */
export class ProductionGateError extends Error {
  readonly keys: string[];
  constructor(problems: readonly GateProblem[]) {
    super(
      `Production configuration refused (${problems.length} problems):\n${problems
        .map((p) => `- ${p.message}`)
        .join("\n")}`,
    );
    this.name = "ProductionGateError";
    this.keys = problems.map((p) => p.key);
  }
}

/** Throws a `ProductionGateError` when `productionGateProblems(env)` is non-empty. */
export function assertProductionReady(env: Env = process.env): void {
  const problems = productionGateProblems(env);
  if (problems.length > 0) throw new ProductionGateError(problems);
}
