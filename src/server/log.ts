import { EnvError } from "./env.ts";

/**
 * The server logger. Every line is one JSON object, `{ level, event, ...fields, err? }`, written
 * through `console.log` / `console.warn` / `console.error` (Vercel keeps stdout and stderr).
 *
 * Redaction is by shape first, pattern second (Phase H plan rulings, preflight R7):
 * - A string field value is kept only when it matches one of the kept shapes below; any other
 *   string becomes `"[redacted]"`. No regex recognises a name or an address, but an allowlist
 *   never lets one through.
 * - The scrubbed patterns (phones, emails, OTP-like digits, tokens, keys, URIs) run as the
 *   second line of defence on kept values, on the event text and on the `EnvError` detail.
 * - An ObjectId is kept in full without the scrub: its 24 hex characters cannot hold an email,
 *   key, token or URI, and the digit patterns would hit about 1 in 6 real ids. An order number
 *   or gateway id skips only the six-digit scrub, for the same reason, so a phone number
 *   dressed up as `pay_9876543210` is still redacted.
 * - A code or reference value, or any number, under a key that names personal data (`name`,
 *   `phone`, `otp`, `secret`, ...) is redacted too: `"priyanka"` fits the code shape and an OTP
 *   is a plain number.
 * - Inputs are length-capped before any regex runs, so the cost of a line is bounded.
 * - Errors are logged by class name (and a code-shaped or numeric `code`), never by message or
 *   stack. `EnvError` is the one exception: its message names env keys only and is scrubbed.
 *
 * The logger never throws.
 */

export type LogValue = string | number | boolean | null;
export type LogFields = Record<string, LogValue>;

const REDACTED = "[redacted]";
const REDACTED_EVENT = "[redacted event]";
const LOG_FAILURE = '{"level":"error","event":"log failure"}';

const OBJECT_ID = /^[0-9a-f]{24}$/;
const ORDER_NUMBER = /^AAR-\d{4}-\d{5,}$/;
const GATEWAY_ID = /^(pay|order|rfnd|evt)_[A-Za-z0-9]{8,32}$/;
const CODE = /^[a-z][a-z0-9_.:-]{0,63}$/;
const ERROR_NAME = /^[A-Z][A-Za-z0-9]{0,63}$/;
const REFERENCE = /^(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9_-]{8,24}$/;
const FIELD_KEY = /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/;
const EVENT = /^[a-z][a-z0-9 _.:-]{0,79}$/;

/** Keys the line itself owns; a field with one of these names is dropped. */
const RESERVED_KEYS = new Set(["level", "event", "err", "detail"]);

/**
 * Length caps, applied before any regex runs so the scrub cost stays bounded (a 50 KB event
 * used to block the event loop for seconds). No kept value is longer than 64 characters and no
 * event longer than 80, so anything past these limits is refused outright; `scrub` truncates.
 */
const MAX_VALUE_LENGTH = 64;
const MAX_EVENT_INPUT = 256;
const MAX_SCRUB_INPUT = 1024;
const TRUNCATED = "[truncated]";

/** A Node system error code (`ECONNRESET`, `ETIMEDOUT`): capitals only, so it cannot hold digits or a name in its usual form. */
const SYSTEM_CODE = /^E[A-Z]{2,31}$/;

const MOBILE = /(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{9}(?!\d)/g;
/** A mobile number written in groups (`98765 43210`, `98765-43210`), mostly seen in event text. */
const SPACED_MOBILE = /(?<!\d)(?:\+?91[\s-]?)?[6-9](?:[\s-]?\d){9}(?!\d)/g;
const SIX_DIGITS = /(?<!\d)\d{6}(?!\d)/g;

/** Order matters: URIs and headers go first so the email and token patterns see no half-match. */
const SCRUBBED: readonly RegExp[] = [
  /mongodb(\+srv)?:\/\/\S+/g,
  /\b[a-zA-Z][a-zA-Z0-9+.-]*:\/\/\S+/g,
  /Bearer\s+\S+/g,
  /rzp_(test|live)_[A-Za-z0-9]+/g,
  /[^\s@]+@[^\s@]+\.[^\s@]+/g,
  /[0-9a-fA-F]{32,}/g,
  /[A-Za-z0-9_-]{32,}/g,
  MOBILE,
  SPACED_MOBILE,
  SIX_DIGITS,
];
const SCRUBBED_EXCEPT_SIX_DIGITS = SCRUBBED.filter((p) => p !== SIX_DIGITS);

/**
 * Key words that name personal data or secrets. A field key is split into words
 * (`patientName` → `patient`, `name`); a match redacts a code- or reference-shaped value. An
 * id-shaped value (`otpChallengeId: <ObjectId>`) is still kept.
 */
export const SENSITIVE_KEY_WORDS: ReadonlySet<string> = new Set(
  (
    "name phone mobile email otp pin pincode address line street city landmark " +
    "token secret password pass key signature sig note notes content text body " +
    "message cookie auth patient doctor customer recipient medicine drug dose " +
    "diagnosis aadhaar aadhar pan dob birth gender upi vpa card account ip ipv " +
    "zip zipcode postal postcode postalcode"
  ).split(" "),
);

/**
 * A number is kept under a personal word when the key's last word says it is a counter, a size,
 * or a duration (`otpAttempts`, `contentLength`, `tokenTtlSeconds`) and the value is an integer
 * below 100,000: those are what abuse monitoring needs, while `{ otp: 482913 }`,
 * `{ otpAttempts: 482913 }` and `{ accountId: 123456789012 }` stay redacted (`id` is no suffix).
 */
const NUMERIC_KEY_SUFFIXES = new Set("count attempts length bytes ms seconds ttl".split(" "));
/** A plausible counter has at most five digits: an OTP or pincode has six, an id or phone more. */
const MAX_COUNTER = 100_000;

/** The key's words, as a camelCase reader would split it (`APIKey` → `api`, `key`). */
function keyWords(key: string): string[] {
  return key
    .replace(/([A-Z]{2,})s(?![a-z])/g, "$1_") // a plural acronym: userIPs → user, ip
    .replace(/([a-zA-Z])([0-9])/g, "$1_$2") // otp2, address2Line
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
    .split("_")
    .filter(Boolean);
}

/**
 * True when the key names personal data. Beyond its plain words, it checks:
 * - an acronym glued to a lowercase word, split both ways (`APIsecret` → `api`, `secret`;
 *   `clientIPv6` → `client`, `ip`, `v`, `6`), since `APIKey` and `APIsecret` read alike;
 * - each word without a plural `s` (`otpsSent` → `otp`, `keys` → `key`);
 * - each pair of neighbouring words joined (`postCode` → `postcode`).
 */
function isSensitiveKey(key: string, words: readonly string[]): boolean {
  const glued = key.replace(/([A-Z]{2,})([a-z])/g, "$1_$2");
  const all = glued === key ? words : [...words, ...keyWords(glued)];
  const candidates = [
    ...all,
    ...all.filter((w) => w.length > 2 && w.endsWith("s")).map((w) => w.slice(0, -1)),
    ...words.slice(1).map((w, i) => `${words[i]}${w}`),
  ];
  return candidates.some((w) => SENSITIVE_KEY_WORDS.has(w));
}

function hasPattern(text: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((p) => {
    p.lastIndex = 0;
    const hit = p.test(text);
    p.lastIndex = 0;
    return hit;
  });
}

/**
 * Drops the partial last token and any trailing digit groups from a cut text, scanning back from
 * the end once (a regex here backtracked: 638 ms on 1 KB of digits followed by short words).
 */
function dropCutTail(t: string): string {
  let end = t.length;
  while (end > 0 && !/\s/.test(t[end - 1] ?? "")) end--;
  let start = end;
  while (start > 0 && /[\d\s+-]/.test(t[start - 1] ?? "")) start--;
  while (start < end && !/[+\d]/.test(t[start] ?? "")) start++;
  return t.slice(0, start < end ? start : end);
}

/**
 * Replaces each scrubbed pattern in `text` with `[redacted]`. Text over 1024 characters is cut
 * first, the partial last token and any trailing digit groups dropped (half an email or phone
 * no longer matches its pattern) and
 * `[truncated]` appended.
 */
export function scrub(text: string): string {
  let t = text;
  // The cut also drops trailing digit groups, so `98765 4|3210` leaves no `98765`.
  if (t.length > MAX_SCRUB_INPUT) t = dropCutTail(t.slice(0, MAX_SCRUB_INPUT)) + TRUNCATED;
  return SCRUBBED.reduce((acc, p) => acc.replace(p, REDACTED), t);
}

function redactString(v: string, sensitiveKey: boolean): string {
  if (v.length > MAX_VALUE_LENGTH) return REDACTED;
  if (OBJECT_ID.test(v)) return v;
  if (ORDER_NUMBER.test(v) || GATEWAY_ID.test(v)) {
    return hasPattern(v, SCRUBBED_EXCEPT_SIX_DIGITS) ? REDACTED : v;
  }
  if (sensitiveKey) return REDACTED;
  if (CODE.test(v) || REFERENCE.test(v)) return hasPattern(v, SCRUBBED) ? REDACTED : v;
  return REDACTED;
}

function redactNumber(v: number): LogValue {
  // A phone number passed as a number is still a phone number.
  return Number.isInteger(v) && hasPattern(String(Math.abs(v)), [MOBILE]) ? REDACTED : v;
}

/**
 * Keeps numbers, booleans and null; keeps a string only if it matches a kept shape and holds no
 * scrubbed pattern; anything else is `"[redacted]"`.
 */
export function redactValue(v: LogValue): LogValue {
  return redactField("", v);
}

function redactField(key: string, v: unknown): LogValue {
  if (v === null || typeof v === "boolean") return v;
  const words = keyWords(key);
  const sensitiveKey = isSensitiveKey(key, words);
  // An OTP or a pincode is just as personal as a number: `{ otp: 482913 }` is redacted.
  if (typeof v === "number") {
    const counter =
      NUMERIC_KEY_SUFFIXES.has(words.at(-1) ?? "") &&
      Number.isInteger(v) &&
      Math.abs(v) < MAX_COUNTER;
    return sensitiveKey && !counter ? REDACTED : redactNumber(v);
  }
  if (typeof v === "string") return redactString(v, sensitiveKey);
  return REDACTED;
}

function redactEvent(event: unknown): string {
  if (typeof event !== "string" || event.length > MAX_EVENT_INPUT) return REDACTED_EVENT;
  const scrubbed = scrub(event);
  return EVENT.test(scrubbed.replaceAll(REDACTED, "x")) ? scrubbed : REDACTED_EVENT;
}

/**
 * What an error contributes to a line: its class name, its code when that is code-shaped or a
 * plain number (Mongo's 11000), and, for `EnvError` only, the scrubbed message as `detail`.
 */
export function errorInfo(err: unknown): { err: string; code?: string; detail?: string } {
  if (typeof err !== "object" || err === null) return { err: "NonError" };
  const name = (err as { name?: unknown }).name;
  if (typeof name !== "string") return { err: "NonError" };
  const out: { err: string; code?: string; detail?: string } = {
    err: ERROR_NAME.test(name) && !hasPattern(name, SCRUBBED) ? name : REDACTED,
  };
  const code = (err as { code?: unknown }).code;
  if (typeof code === "string" && code.length <= MAX_VALUE_LENGTH && SYSTEM_CODE.test(code))
    out.code = code;
  else if (
    typeof code === "string" &&
    code.length <= MAX_VALUE_LENGTH &&
    CODE.test(code) &&
    !hasPattern(code, SCRUBBED)
  )
    out.code = code;
  else if (typeof code === "number" && Number.isInteger(code) && redactNumber(code) === code)
    out.code = String(code);
  if (err instanceof EnvError) out.detail = scrub(err.message);
  return out;
}

type Level = "info" | "warn" | "error";
const STREAM = { info: "log", warn: "warn", error: "error" } as const;

function write(
  level: Level,
  event: string,
  fields: LogFields | undefined,
  err?: { e: unknown },
): void {
  try {
    const line: Record<string, LogValue> = { level, event: redactEvent(event) };
    if (fields && typeof fields === "object") {
      for (const [key, value] of Object.entries(fields)) {
        if (value === undefined || !FIELD_KEY.test(key) || RESERVED_KEYS.has(key)) continue;
        line[key] = redactField(key, value);
      }
    }
    if (err) Object.assign(line, errorInfo(err.e));
    const text = JSON.stringify(line);
    try {
      // The logger is the one server module allowed to touch the console (log-guard.test.ts).
      console[STREAM[level]](text);
    } catch {
      // A closed stdout must not take the request down with it.
    }
  } catch {
    try {
      console.error(LOG_FAILURE);
    } catch {
      // Nothing left to report to.
    }
  }
}

export const log = {
  info(event: string, fields?: LogFields): void {
    write("info", event, fields);
  },
  warn(event: string, fields?: LogFields): void {
    write("warn", event, fields);
  },
  error(event: string, err?: unknown, fields?: LogFields): void {
    write("error", event, fields, err === undefined ? undefined : { e: err });
  },
};
