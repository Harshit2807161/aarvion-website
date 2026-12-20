/**
 * Browser client for the account routes (`/api/account/**`; shapes in docs/dev/architecture.md).
 * It talks to the HTTP contracts only and imports `src/server/**` for types alone. No function
 * throws: a transport failure, a timeout, an abort, a non-JSON body or any unexpected status
 * becomes `{ ok: false, error: "network" }`. A 401 is `unauthenticated` and a 429 is
 * `rate_limited` (with `retryAfterSec` from the body), whichever
 * route answered; a route's own codes are listed per function. Nothing here logs: a name, phone
 * and email are personal data. P7 to P9 add their functions below. An address is personal data too.
 */
import { call } from "@/components/auth/session-call";
import type { AddressInput, AddressView } from "@/server/account/addresses";
import type { ProfileView } from "@/server/account/profile";
import type { DeleteRequestView } from "@/server/privacy/requests";

export type { AddressInput, AddressView, ProfileView };

/** What every account route can answer besides its own codes. */
export type CommonError = "unauthenticated" | "rate_limited" | "network";
export type Failure<E extends string = never> = {
  ok: false;
  error: CommonError | E;
  retryAfterSec?: number;
};

const TIMEOUT_MS = 15_000;
const EXPORT_TIMEOUT_MS = 60_000;

/**
 * One signal for the request: the 15 s timeout, and the caller's abort when given. `call` spreads
 * `init` after its own timeout signal, so passing the caller's signal alone would drop the timeout.
 */
function requestSignal(
  caller?: AbortSignal,
  timeoutMs = TIMEOUT_MS,
): { signal: AbortSignal; done: () => void } {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  const onAbort = () => ctl.abort();
  if (caller?.aborted) ctl.abort();
  else caller?.addEventListener("abort", onAbort, { once: true });
  return {
    signal: ctl.signal,
    done: () => {
      clearTimeout(timer);
      caller?.removeEventListener("abort", onAbort);
    },
  };
}

type Reply = Awaited<ReturnType<typeof call>>;

async function send(path: string, init: RequestInit, caller?: AbortSignal): Promise<Reply> {
  if (caller?.aborted) return null;
  const { signal, done } = requestSignal(caller);
  try {
    return await call(path, { ...init, signal });
  } finally {
    done();
  }
}

/** The wait the route names in its 429 body (it sends no wait the body does not also carry). */
function wait(reply: NonNullable<Reply>): number | undefined {
  const v = reply.body?.retryAfterSec;
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
}

/**
 * The failure for an answer that is not the route's success: 401, 429, a code the route lists in
 * `own` (matched on the body's `error`), else `network`.
 */
export function failure<E extends string>(reply: Reply, own: readonly E[] = []): Failure<E> {
  if (!reply) return { ok: false, error: "network" };
  if (reply.status === 401) return { ok: false, error: "unauthenticated" };
  const code = reply.body?.error;
  if (reply.status === 429) {
    const w = wait(reply);
    const specific = own.find((c) => c === code);
    return {
      ok: false,
      error: specific ?? "rate_limited",
      ...(w === undefined ? {} : { retryAfterSec: w }),
    };
  }
  const specific = own.find((c) => c === code);
  return { ok: false, error: specific ?? "network" };
}

/** A profile as the routes send it; anything else is not a success. */
function toProfile(body: Record<string, unknown> | null | undefined): ProfileView | null {
  const p = body?.profile;
  if (!p || typeof p !== "object") return null;
  const v = p as Record<string, unknown>;
  const okChannel = (c: unknown) =>
    c === null || (typeof c === "object" && typeof (c as { value?: unknown }).value === "string");
  const named = v.name === null || typeof v.name === "string";
  return named && okChannel(v.phone) && okChannel(v.email) ? (p as ProfileView) : null;
}

export type ProfileResult = { ok: true; profile: ProfileView } | Failure;

/** `DELETE /api/account/google`: 200; 409 `email_required` (no verified email to sign in with); 401; 429. */
export async function disconnectGoogle(): Promise<{ ok: true } | Failure<"email_required">> {
  const r = await send("/api/account/google", { method: "DELETE" });
  return r?.status === 200 ? { ok: true } : failure(r, ["email_required"] as const);
}
export type SaveNameResult = { ok: true; profile: ProfileView } | Failure<"invalid_request">;

/** `GET /api/account/profile`: 200 `{ profile }`; 401. */
export async function fetchProfile(signal?: AbortSignal): Promise<ProfileResult> {
  const r = await send("/api/account/profile", { method: "GET", cache: "no-store" }, signal);
  const profile = r?.status === 200 ? toProfile(r.body) : null;
  return profile ? { ok: true, profile } : failure(r);
}

/** `PATCH /api/account/profile` `{ name }`: 200 `{ profile }`; 400 `invalid_request`; 401; 429. */
export async function saveName(name: string): Promise<SaveNameResult> {
  const r = await send("/api/account/profile", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const profile = r?.status === 200 ? toProfile(r.body) : null;
  return profile ? { ok: true, profile } : failure(r, ["invalid_request"] as const);
}

/** The UI's names for the two channels; the server calls the first one `phone` (mapped here only). */
export type ChannelKind = "mobile" | "email";
const SERVER_CHANNEL: Record<ChannelKind, "phone" | "email"> = { mobile: "phone", email: "email" };

const SEND_CODES = [
  "invalid_identifier",
  "unchanged",
  "resend_cooldown",
  "delivery_failed",
  "reauth_required",
  "staff_account",
] as const;
export type SendChannelResult = { ok: true } | Failure<(typeof SEND_CODES)[number]>;

/**
 * `POST /api/account/channels/send`: a link code to a phone or email to add or switch to. 200
 * `{ ok: true }`; 400 `invalid_identifier`; 403 `reauth_required` (the session is over 10 minutes
 * old: sign in again) or `staff_account`; 409 `unchanged`; 429 `resend_cooldown` or `rate_limited`;
 * 503 `delivery_failed`. `identifier` is the 10 digits for a mobile.
 */
export async function sendChannelCode(
  kind: ChannelKind,
  identifier: string,
  signal?: AbortSignal,
): Promise<SendChannelResult> {
  const r = await send(
    "/api/account/channels/send",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channel: SERVER_CHANNEL[kind], identifier }),
    },
    signal,
  );
  if (r?.status === 200) return r.body?.ok === true ? { ok: true } : failure(null);
  return failure(r, SEND_CODES);
}

const VERIFY_CODES = [
  "invalid_code",
  "identifier_taken",
  "too_many_attempts",
  "reauth_required",
  "staff_account",
] as const;
export type VerifyChannelResult =
  | { ok: true; change: "added" | "changed"; profile: ProfileView }
  | Failure<(typeof VERIFY_CODES)[number]>;

/**
 * `POST /api/account/channels/verify`: checks the code and moves the channel to the account. 200
 * `{ change, profile }` (a change ends the other sessions); 400 `invalid_code`; 403
 * `reauth_required` or `staff_account`; 409 `identifier_taken`; 429 `too_many_attempts` or
 * `rate_limited`.
 */
export async function verifyChannelCode(
  kind: ChannelKind,
  identifier: string,
  code: string,
  signal?: AbortSignal,
): Promise<VerifyChannelResult> {
  const r = await send(
    "/api/account/channels/verify",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channel: SERVER_CHANNEL[kind], identifier, code }),
    },
    signal,
  );
  const change = r?.body?.change;
  const profile = r?.status === 200 ? toProfile(r.body) : null;
  if (profile && (change === "added" || change === "changed")) return { ok: true, change, profile };
  return failure(r, VERIFY_CODES);
}

const STR_FIELDS = ["id", "name", "mobile", "line1", "line2", "pincode", "city", "state"] as const;

/** One address as the routes send it (`AddressView`); anything else is not a success. */
function isAddress(v: unknown): v is AddressView {
  if (!v || typeof v !== "object") return false;
  const a = v as Record<string, unknown>;
  return (
    STR_FIELDS.every((f) => typeof a[f] === "string") &&
    typeof a.isDefault === "boolean" &&
    (a.landmark === undefined || typeof a.landmark === "string")
  );
}

/** The `addresses` array of a body, or null unless every entry is an address. */
function toBook(v: unknown): AddressView[] | null {
  return Array.isArray(v) && v.every(isAddress) ? v : null;
}

export type AddressBookResult = { ok: true; addresses: AddressView[] } | Failure;
export type AddressSaveResult<E extends string = never> =
  { ok: true; address: AddressView; addresses: AddressView[] } | Failure<E>;

/** A 2xx body that carries `address` and `addresses`, else the failure for the reply. */
function savedOr<E extends string>(r: Reply, own: readonly E[]): AddressSaveResult<E> {
  const address = r && r.status >= 200 && r.status < 300 && r.body?.address;
  const addresses = r && toBook(r.body?.addresses);
  return isAddress(address) && addresses ? { ok: true, address, addresses } : failure(r, own);
}

/** A 200 body that carries `addresses`, else the failure for the reply. */
function bookOr<E extends string>(
  r: Reply,
  own: readonly E[],
): { ok: true; addresses: AddressView[] } | Failure<E> {
  const addresses = r?.status === 200 ? toBook(r.body?.addresses) : null;
  return addresses ? { ok: true, addresses } : failure(r, own);
}

const JSON_HEADERS = { "Content-Type": "application/json" };
const addressPath = (id: string) => `/api/account/addresses/${encodeURIComponent(id)}`;

/** `GET /api/account/addresses`: 200 `{ addresses }`, the default first; 401. */
export async function listAddresses(signal?: AbortSignal): Promise<AddressBookResult> {
  return bookOr(
    await send("/api/account/addresses", { method: "GET", cache: "no-store" }, signal),
    [],
  );
}

/**
 * `POST /api/account/addresses` (an `AddressInput`): 201 `{ address, addresses }`, or 200 with the
 * same body when an identical address is already stored (a retry adds nothing; both are
 * successes); 409 `address_limit`; 400 `invalid_request`; 401; 429.
 */
export async function addAddress(
  input: AddressInput,
): Promise<AddressSaveResult<"address_limit" | "invalid_request">> {
  const r = await send("/api/account/addresses", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
  return savedOr(r, ["address_limit", "invalid_request"] as const);
}

/** `PUT /api/account/addresses/[id]` (an `AddressInput`): 200 `{ address, addresses }`; 404 `not_found`; 400; 401; 429. */
export async function updateAddress(
  id: string,
  input: AddressInput,
): Promise<AddressSaveResult<"not_found" | "invalid_request">> {
  const r = await send(addressPath(id), {
    method: "PUT",
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
  return savedOr(r, ["not_found", "invalid_request"] as const);
}

/** `DELETE /api/account/addresses/[id]`: 200 `{ addresses }` (the book that is left); 404 `not_found`; 401; 429. */
export async function deleteAddress(id: string) {
  return bookOr(await send(addressPath(id), { method: "DELETE" }), ["not_found"] as const);
}

/** `POST /api/account/addresses/[id]/default` (no body): 200 `{ addresses }`; 404 `not_found`; 401; 429. */
export async function setDefaultAddress(id: string) {
  return bookOr(await send(`${addressPath(id)}/default`, { method: "POST" }), [
    "not_found",
  ] as const);
}

export type SetMarketingResult = { ok: true; profile: ProfileView } | Failure<"no_consent_record">;

/**
 * `PUT /api/account/consents/marketing` `{ optedIn }`: 200 `{ profile }`; 409 `no_consent_record`
 * (the account has no sign-up consent on file, so there is nothing to change); 401; 429.
 */
export async function setMarketing(optedIn: boolean): Promise<SetMarketingResult> {
  const r = await send("/api/account/consents/marketing", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ optedIn }),
  });
  const profile = r?.status === 200 ? toProfile(r.body) : null;
  return profile ? { ok: true, profile } : failure(r, ["no_consent_record"] as const);
}

export type ExportResult = { ok: true; blob: Blob; filename: string } | Failure<"export_too_large">;

const EXPORT_FALLBACK_NAME = "aarvion-data.json";

/** The name in `Content-Disposition`, if it is a plain file name; the download is never named by an odd header. */
function exportFilename(header: string | null): string {
  const name = header?.match(/filename="([^"]+)"/)?.[1];
  return name && /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(name) ? name : EXPORT_FALLBACK_NAME;
}

/**
 * `GET /api/account/privacy/export`: the caller's data as a file. 200 gives the blob and the file
 * name from `Content-Disposition` (`aarvion-data.json` without a usable one); 401; 409
 * `export_too_large`; 429 (5 a day, with the wait); anything else, including the cross-site 403,
 * is `network`. The body is personal data: it is returned to the caller and never kept here.
 */
export async function downloadExport(signal?: AbortSignal): Promise<ExportResult> {
  if (signal?.aborted) return { ok: false, error: "network" };
  // A whole account's JSON can be large: the file read (headers and body) has its own, longer limit.
  const { signal: s, done } = requestSignal(signal, EXPORT_TIMEOUT_MS);
  try {
    const res = await fetch("/api/account/privacy/export", {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      signal: s,
    });
    if (res.status === 200) {
      const blob = await res.blob();
      return { ok: true, blob, filename: exportFilename(res.headers.get("Content-Disposition")) };
    }
    let body: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = await res.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        body = parsed as Record<string, unknown>;
    } catch {
      body = null;
    }
    return failure({ status: res.status, ok: false, body }, ["export_too_large"] as const);
  } catch {
    return { ok: false, error: "network" };
  } finally {
    done();
  }
}

/** The server's request as it travels in JSON: the two dates are ISO strings. */
export type DeletionRequestView = Omit<DeleteRequestView, "createdAt" | "closedAt"> & {
  createdAt: string;
  closedAt: string | null;
};
export type DeletionRequestResult = { ok: true; request: DeletionRequestView | null } | Failure;

const STATUSES = ["open", "done", "refused"];
const REASONS = ["open_orders", "staff_account", "legal_hold", "other"];

/** A request as the route sends it, or `undefined` for a shape this page does not know. */
function toRequest(v: unknown): DeletionRequestView | null | undefined {
  if (v === null) return null;
  if (!v || typeof v !== "object") return undefined;
  const r = v as Record<string, unknown>;
  const ok =
    typeof r.id === "string" &&
    typeof r.status === "string" &&
    STATUSES.includes(r.status) &&
    (r.reason === null || (typeof r.reason === "string" && REASONS.includes(r.reason))) &&
    typeof r.createdAt === "string" &&
    Number.isFinite(Date.parse(r.createdAt)) &&
    (r.closedAt === null || typeof r.closedAt === "string");
  return ok ? (v as DeletionRequestView) : undefined;
}

/** `GET /api/account/privacy/delete-request`: 200 `{ request }`, the latest one or `null`; 401. */
export async function getDeletionRequest(signal?: AbortSignal): Promise<DeletionRequestResult> {
  const r = await send(
    "/api/account/privacy/delete-request",
    { method: "GET", cache: "no-store" },
    signal,
  );
  const request = r?.status === 200 && r.body ? toRequest(r.body.request) : undefined;
  return request === undefined ? failure(r) : { ok: true, request };
}

/**
 * `POST /api/account/privacy/delete-request` (no body): asks the owner to delete the account.
 * 201 for a new request, 200 for the one already open; 401; 429 (3 a day, every call counts).
 * It deletes nothing: read the request again with `getDeletionRequest`.
 */
export async function requestDeletion(): Promise<{ ok: true } | Failure> {
  const r = await send("/api/account/privacy/delete-request", { method: "POST" });
  const done = (r?.status === 200 || r?.status === 201) && r.body?.status === "open";
  return done ? { ok: true } : failure(r);
}
