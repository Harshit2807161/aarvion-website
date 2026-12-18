/**
 * Browser client for `/api/admin/**` (and the logout call). It never throws: a timeout, a
 * transport failure or a non-JSON reply becomes `{ ok: false, status: 0, error: "network" }`
 * (an error status with no readable body keeps its status). A 401 means the staff session is
 * gone (idle, expired, revoked, suspended): it dispatches `ADMIN_SIGNED_OUT_EVENT` so the gate
 * can replace the shell with the sign-in panel from wherever the call was made.
 *
 * Nothing here logs and nothing is cached: bodies hold customer and staff data.
 *
 * It also notes when the server last answered this tab (`lastAdminAnswerAt`): every answer,
 * whatever its status, was a request that slid the staff session's idle window, which is what
 * the gate's keep-alive needs to know.
 */

export const ADMIN_SIGNED_OUT_EVENT = "aarvion:admin-signed-out";

/** Same budget as the login client (`components/auth/api.ts`). */
export const ADMIN_REQUEST_TIMEOUT_MS = 15_000;
/**
 * A raw body (a product photo, up to 4 MiB) gets longer: at 15 s a photo on an uplink under
 * about 2.2 Mbps, common on mobile data, always aborted on the client while the server could
 * still store it (D24 Minor 5).
 */
export const ADMIN_UPLOAD_TIMEOUT_MS = 60_000;

export type AdminResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; error: string; data?: unknown; retryAfterSec?: number };

export type AdminInit = {
  method?: "GET" | "POST" | "PATCH" | "PUT";
  /** Sent as JSON. */
  body?: unknown;
  /** Sent as is, with the blob's own type (an image upload). Wins over `body`. */
  raw?: Blob;
};

const NETWORK = { ok: false, status: 0, error: "network" } as const;

let lastAnswerAt = 0;

/** When (ms since the epoch) the server last answered a request from this tab; 0 if never. */
export function lastAdminAnswerAt(): number {
  return lastAnswerAt;
}

export async function adminFetch<T>(path: string, init: AdminInit = {}): Promise<AdminResult<T>> {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = {};
  let body: BodyInit | undefined;
  if (init.raw) {
    body = init.raw;
    headers["Content-Type"] = init.raw.type || "application/octet-stream";
  } else if (init.body !== undefined) {
    body = JSON.stringify(init.body);
    headers["Content-Type"] = "application/json";
  }
  // A hung request must settle, or a screen's busy state never clears.
  const ctl = new AbortController();
  const timer = setTimeout(
    () => ctl.abort(),
    init.raw ? ADMIN_UPLOAD_TIMEOUT_MS : ADMIN_REQUEST_TIMEOUT_MS,
  );
  try {
    const res = await fetch(path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      signal: ctl.signal,
      ...(Object.keys(headers).length > 0 && { headers }),
      ...(body !== undefined && { body }),
    });
    lastAnswerAt = Date.now();
    const text = await res.text();
    if (res.status === 401 && typeof window !== "undefined")
      window.dispatchEvent(new Event(ADMIN_SIGNED_OUT_EVENT));
    let parsed: unknown;
    try {
      parsed = text === "" ? null : JSON.parse(text);
    } catch {
      return res.ok ? NETWORK : { ok: false, status: res.status, error: "network" };
    }
    if (res.ok) return { ok: true, data: parsed as T };
    const error =
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as { error?: unknown }).error === "string"
        ? (parsed as { error: string }).error
        : "network";
    const wait = Number(res.headers.get("Retry-After"));
    return {
      ok: false,
      status: res.status,
      error,
      ...(parsed !== null && { data: parsed }),
      ...(Number.isFinite(wait) &&
        wait >= 0 &&
        res.headers.get("Retry-After") && { retryAfterSec: wait }),
    };
  } catch {
    return NETWORK;
  } finally {
    clearTimeout(timer);
  }
}

/** The error code of a failed binary GET: the body's own (`rate_limited`), else by status. */
async function errorCode(res: Response): Promise<string> {
  try {
    const code = ((await res.json()) as { error?: unknown }).error;
    if (typeof code === "string" && /^[a-z_]{1,40}$/.test(code)) return code;
  } catch {
    // not JSON: fall through to the status
  }
  if (res.status === 401) return "unauthenticated";
  if (res.status === 403) return "forbidden";
  if (res.status === 404) return "not_found";
  if (res.status === 429) return "rate_limited";
  return res.status >= 500 ? "server" : "network";
}

/**
 * `GET` of a binary body (the prescription file): the bytes and the response's own type. A 401
 * signals sign-out like `adminFetch`; any failure is `{ ok: false }` with the status, never a
 * throw. The bytes are the caller's to hold and drop: nothing is cached or logged.
 */
export async function adminFetchBytes(
  path: string,
): Promise<AdminResult<{ bytes: ArrayBuffer; type: string }>> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ADMIN_REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(path, {
      credentials: "same-origin",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      signal: ctl.signal,
    });
    lastAnswerAt = Date.now();
    if (res.status === 401 && typeof window !== "undefined")
      window.dispatchEvent(new Event(ADMIN_SIGNED_OUT_EVENT));
    if (!res.ok) return { ok: false, status: res.status, error: await errorCode(res) };
    return {
      ok: true,
      data: { bytes: await res.arrayBuffer(), type: res.headers.get("content-type") ?? "" },
    };
  } catch {
    return NETWORK;
  } finally {
    clearTimeout(timer);
  }
}
