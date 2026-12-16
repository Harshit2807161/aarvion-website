/**
 * Browser client for the account routes (`/api/account/**`; shapes in docs/dev/architecture.md).
 * It talks to the HTTP contracts only and imports `src/server/**` for types alone. No function
 * throws: a transport failure, a timeout, an abort, a non-JSON body or any unexpected status
 * becomes `{ ok: false, error: "network" }`. A 401 is `unauthenticated` and a 429 is
 * `rate_limited` (with `retryAfterSec` from the body), whichever
 * route answered; a route's own codes are listed per function. Nothing here logs: a name, phone
 * and email are personal data. P7 to P9 add their functions below.
 */
import { call } from "@/components/auth/api";
import type { ProfileView } from "@/server/account/profile";

export type { ProfileView };

/** What every account route can answer besides its own codes. */
export type CommonError = "unauthenticated" | "rate_limited" | "network";
export type Failure<E extends string = never> = {
  ok: false;
  error: CommonError | E;
  retryAfterSec?: number;
};

const TIMEOUT_MS = 15_000;

/**
 * One signal for the request: the 15 s timeout, and the caller's abort when given. `call` spreads
 * `init` after its own timeout signal, so passing the caller's signal alone would drop the timeout.
 */
function requestSignal(caller?: AbortSignal): { signal: AbortSignal; done: () => void } {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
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
