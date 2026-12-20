import { z } from "zod";
import { SMS_TEMPLATES, type SmsTemplate } from "./notifications/rules.ts";

const emptyToUndefined = (v: unknown) => (v === "" ? undefined : v);

const appUrl = z.preprocess(emptyToUndefined, z.url().optional());
const vercelEnv = z.preprocess(
  emptyToUndefined,
  z.enum(["production", "preview", "development"]).optional(),
);

const MSG91_TEMPLATE_ID = z.string().regex(/^[A-Za-z0-9]{8,40}$/);
const msg91TemplateMap = z.strictObject({
  ...Object.fromEntries(SMS_TEMPLATES.map((t) => [t, MSG91_TEMPLATE_ID.optional()])),
  otp: MSG91_TEMPLATE_ID,
}) as unknown as z.ZodType<Partial<Record<SmsTemplate, string>> & { otp: string }>;

/**
 * `MSG91_TEMPLATES`: a JSON object from logical template (`SMS_TEMPLATES`) to MSG91 template id,
 * `otp` required. Any failure is one fixed message, so neither the value nor a key from it is echoed.
 */
const msg91Templates = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .transform((raw, ctx) => {
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        json = undefined;
      }
      const parsed = msg91TemplateMap.safeParse(json);
      if (parsed.success) return parsed.data;
      ctx.addIssue({
        code: "custom",
        message: `must be a JSON object mapping ${SMS_TEMPLATES.join(", ")} to MSG91 template ids (8-40 letters or digits), with otp required`,
      });
      return z.NEVER;
    })
    .optional(),
);

const fields = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  MONGODB_URI: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  MONGODB_DB: z.preprocess(emptyToUndefined, z.string().min(1).default("aarvion")),
  APP_URL: appUrl,
  VERCEL_ENV: vercelEnv,
  /** `none` turns SMS off: email sign-in only (`smsOffered()`, notifications/sms-config.ts). */
  SMS_PROVIDER: z.preprocess(emptyToUndefined, z.enum(["mock", "msg91", "none"]).default("mock")),
  EMAIL_PROVIDER: z.preprocess(emptyToUndefined, z.enum(["mock", "resend"]).default("mock")),
  PAYMENTS_PROVIDER: z.preprocess(
    emptyToUndefined,
    z.enum(["fake", "razorpay", "none"]).default("fake"),
  ),
  /** Razorpay key id; `rzp_test_` or `rzp_live_`. Needed with PAYMENTS_PROVIDER=razorpay. */
  RAZORPAY_KEY_ID: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .regex(/^rzp_(test|live)_[A-Za-z0-9]+$/)
      .optional(),
  ),
  /** Razorpay key secret (Basic auth and the checkout signature). Never commit it. */
  RAZORPAY_KEY_SECRET: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  /** Secret set on the Razorpay dashboard webhook; signs every webhook body. */
  RAZORPAY_WEBHOOK_SECRET: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  /** HMAC key of the fake gateway; at least 32 characters. Unset: a random key per process. */
  FAKE_PAYMENTS_SECRET: z.preprocess(emptyToUndefined, z.string().min(32).optional()),
  /** `1` lets a dev or preview run take online payments before the store is live; ignored in production. */
  ONLINE_PAYMENTS_PREVIEW: z.preprocess(emptyToUndefined, z.literal("1").optional()),
  /** MSG91 auth key, for SMS_PROVIDER=msg91. Vercel env and .env.local only; never commit it. */
  MSG91_AUTH_KEY: z.preprocess(emptyToUndefined, z.string().min(16).optional()),
  /** The DLT sender id (header), six capital letters. Not secret, but set in env, not code. */
  MSG91_SENDER_ID: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .regex(/^[A-Z]{6}$/)
      .optional(),
  ),
  MSG91_TEMPLATES: msg91Templates,
  /** Resend API key, for EMAIL_PROVIDER=resend. Vercel env and .env.local only; never commit it. */
  RESEND_API_KEY: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .regex(/^re_[A-Za-z0-9_]{8,}$/)
      .optional(),
  ),
  /** The sender, `Name <local@domain>` on a Resend-verified domain (`resend.dev` is refused in production). */
  EMAIL_FROM: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .regex(/^.{1,60} <[^<>@\s]+@[^<>@\s]+>$/)
      .optional(),
  ),
  /** Optional reply-to address for every email. */
  EMAIL_REPLY_TO: z.preprocess(emptyToUndefined, z.email().optional()),
  /**
   * The inbox that receives bulk-order enquiries (B1; owner to choose). Required in production
   * (the production gate); unset elsewhere, a mock email provider sends to the dev sink.
   */
  ENQUIRY_INBOX: z.preprocess(emptyToUndefined, z.email().optional()),
  FILE_STORE: z.preprocess(emptyToUndefined, z.enum(["memory", "local", "blob"]).default("memory")),
  /** Folder for FILE_STORE=local (pnpm dev); gitignored. */
  FILE_STORE_LOCAL_DIR: z.preprocess(emptyToUndefined, z.string().min(1).default(".data/files")),
  /** Vercel Blob read-write token for FILE_STORE=blob; Vercel sets it when a store is connected. */
  BLOB_READ_WRITE_TOKEN: z.preprocess(emptyToUndefined, z.string().min(1).optional()),
  OTP_PEPPER: z.preprocess(emptyToUndefined, z.string().min(32).optional()),
  ALLOW_MOCKS_IN_PROD_BUILD: z.preprocess(emptyToUndefined, z.literal("1").optional()),
  /** Google sign-in: both or neither (`googleSignInOffered`). From the Google Cloud console. */
  GOOGLE_CLIENT_ID: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .regex(/^[A-Za-z0-9-]+\.apps\.googleusercontent\.com$/)
      .optional(),
  ),
  /** Vercel env and .env.local only; never commit it. */
  GOOGLE_CLIENT_SECRET: z.preprocess(emptyToUndefined, z.string().min(16).optional()),
  /** `1` offers a fake Google (`/dev/google`) to dev and test runs; refused where mocks are. */
  GOOGLE_SIGN_IN_FAKE: z.preprocess(emptyToUndefined, z.literal("1").optional()),
});

/** Half a Google configuration is a mistake, never a way to turn the sign-in off. */
const schema = fields.superRefine((env, ctx) => {
  if (Boolean(env.GOOGLE_CLIENT_ID) === Boolean(env.GOOGLE_CLIENT_SECRET)) return;
  const missing = env.GOOGLE_CLIENT_ID ? "GOOGLE_CLIENT_SECRET" : "GOOGLE_CLIENT_ID";
  ctx.addIssue({
    code: "custom",
    path: [missing],
    message: "must be set when the other Google sign-in value is",
  });
});

export type Env = z.infer<typeof schema>;

/**
 * True when `value` passes `getEnv()`'s own rule for `key` (unset passes only where the schema
 * allows it). The production gate uses it so a build cannot pass a value that `getEnv()` refuses.
 */
export function envValueValid(key: keyof Env, value: string | undefined): boolean {
  return fields.shape[key].safeParse(value).success;
}

/**
 * The keys `getEnv()` would refuse in `env`, once each, in schema order. Keys only: never a value
 * or a zod message, so the production gate can print them to a build log (H16 I1).
 */
export function envProblemKeys(env: Record<string, string | undefined>): string[] {
  const result = schema.safeParse(env);
  if (result.success) return [];
  const keys = result.error.issues.map((i) => String(i.path[0] ?? "(root)"));
  return [...new Set(keys)];
}

export class EnvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnvError";
  }
}

let cached: Env | undefined;

/** Lazily parses process.env once. Never runs at import time. */
export function getEnv(): Env {
  if (cached) return cached;
  const result = schema.safeParse(process.env);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
    throw new EnvError(`Invalid environment variables:\n${lines.join("\n")}`);
  }
  cached = result.data;
  return cached;
}

/**
 * The two variables the SEO routes need, parsed on their own so an unrelated bad variable cannot
 * take down robots.txt, the sitemap or every product page. `VERCEL_ENV` is validated. `APP_URL` is
 * returned as given (blank is undefined), except in production, where a missing, invalid or
 * non-https value throws: a production site must never publish localhost canonicals or sitemap URLs. Lazy: it
 * throws only when called, never at import. Not cached, so tests can change the environment.
 */
export function getSiteEnv(): { appUrl: string | undefined; vercelEnv: Env["VERCEL_ENV"] } {
  const env = vercelEnv.safeParse(process.env.VERCEL_ENV);
  if (!env.success) {
    throw new EnvError(
      `Invalid environment variables:\nVERCEL_ENV: ${env.error.issues[0]?.message}`,
    );
  }
  const raw = emptyToUndefined(process.env.APP_URL?.trim());
  if (env.data === "production") {
    const url = appUrl.safeParse(raw);
    // z.url() also passes http:, ftp: and the like; a production canonical must be https.
    if (!url.success || url.data === undefined || new URL(url.data).protocol !== "https:") {
      throw new EnvError(
        "APP_URL must be set to the site's public https URL when VERCEL_ENV is production",
      );
    }
  }
  return { appUrl: raw as string | undefined, vercelEnv: env.data };
}

const cronSecret = z.preprocess(emptyToUndefined, z.string().min(32).optional());

/**
 * `CRON_SECRET`, the Bearer secret Vercel Cron sends (optional; at least 32 characters). Parsed on
 * its own, never in `getEnv()`'s schema, so a missing or short value refuses only the cron routes
 * and cannot take the store down. Throws an `EnvError` naming the variable (never its value) when
 * it is unset, empty or short. Not cached, so tests can change it.
 */
export function getCronSecret(): string {
  const parsed = cronSecret.safeParse(process.env.CRON_SECRET);
  if (!parsed.success || parsed.data === undefined) {
    throw new EnvError("CRON_SECRET must be set to at least 32 characters");
  }
  return parsed.data;
}

/** True when `raw` is base64 for exactly 32 bytes (`openssl rand -base64 32`), the AES-256 key. */
export function isValidBackupKey(raw: string | undefined): boolean {
  const v = raw?.trim() ?? "";
  return /^[A-Za-z0-9+/]{43}=$/.test(v) && Buffer.from(v, "base64").length === 32;
}

/**
 * `BACKUP_KEY`, the hourly backup's AES-256-GCM key, parsed on its own like `CRON_SECRET`. Unset:
 * `null` (no backup). Not 32 bytes of base64: an `EnvError` naming the variable, never the value.
 */
export function getBackupKey(): Buffer | null {
  const raw = process.env.BACKUP_KEY?.trim();
  if (!raw) return null;
  if (!isValidBackupKey(raw)) throw new EnvError("BACKUP_KEY must be 32 bytes in base64");
  return Buffer.from(raw, "base64");
}

export function resetEnvForTests(): void {
  cached = undefined;
}

/**
 * The MSG91 adapter's config, for `SMS_PROVIDER=msg91`. Throws an `EnvError` naming the first
 * missing variable (auth key, sender id, templates), never a value.
 */
export function requireMsg91Config(
  env: Pick<Env, "MSG91_AUTH_KEY" | "MSG91_SENDER_ID" | "MSG91_TEMPLATES">,
): { authKey: string; senderId: string; templates: Partial<Record<SmsTemplate, string>> } {
  for (const key of ["MSG91_AUTH_KEY", "MSG91_SENDER_ID", "MSG91_TEMPLATES"] as const) {
    if (env[key] === undefined) throw new EnvError(`Missing required environment variable ${key}`);
  }
  return {
    authKey: env.MSG91_AUTH_KEY as string,
    senderId: env.MSG91_SENDER_ID as string,
    templates: { ...env.MSG91_TEMPLATES },
  };
}

/**
 * The Resend adapter's config, for `EMAIL_PROVIDER=resend`. Throws an `EnvError` naming the first
 * missing variable (API key, sender), never a value. `EMAIL_REPLY_TO` is optional (null when unset).
 */
export function requireResendConfig(
  env: Pick<Env, "RESEND_API_KEY" | "EMAIL_FROM" | "EMAIL_REPLY_TO">,
): { apiKey: string; from: string; replyTo: string | null } {
  for (const key of ["RESEND_API_KEY", "EMAIL_FROM"] as const) {
    if (env[key] === undefined) throw new EnvError(`Missing required environment variable ${key}`);
  }
  return {
    apiKey: env.RESEND_API_KEY as string,
    from: env.EMAIL_FROM as string,
    replyTo: env.EMAIL_REPLY_TO ?? null,
  };
}

/** Returns a required variable or throws an EnvError naming it. */
export function requireEnv<K extends keyof Env>(key: K): NonNullable<Env[K]> {
  const value = getEnv()[key];
  if (value === undefined || value === null) {
    throw new EnvError(`Missing required environment variable ${key}`);
  }
  return value as NonNullable<Env[K]>;
}
