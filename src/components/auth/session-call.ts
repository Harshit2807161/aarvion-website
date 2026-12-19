/**
 * The same-origin request helper and the one session question the header asks on every page.
 *
 * Its own module because the header pill is first-load: Turbopack keeps one copy of a module with
 * every export any chunk uses, so while these lived in `api.ts` every page also shipped the code
 * that sends and checks sign-in codes and signs out. Keep anything only a lazy surface needs out.
 */

export const REQUEST_TIMEOUT_MS = 15_000;

export type Json = Record<string, unknown>;
export type Reply = { status: number; ok: boolean; body: Json | null } | null;

/** A timeout signal; browsers without `AbortSignal.timeout` get a timer-backed controller. */
export function timeoutSignal(ms: number): { signal: AbortSignal; clear: () => void } {
  if (typeof AbortSignal.timeout === "function") {
    return { signal: AbortSignal.timeout(ms), clear: () => {} };
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  return { signal: ctl.signal, clear: () => clearTimeout(timer) };
}

/** Sends the request and parses a JSON object body; null on transport failure. */
export async function call(path: string, init: RequestInit): Promise<Reply> {
  // A hung request must settle, or the busy state of the screen never clears.
  const { signal, clear } = timeoutSignal(REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(path, { credentials: "same-origin", signal, ...init });
    let body: Json | null = null;
    try {
      const parsed: unknown = await res.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Json;
    } catch {
      body = null;
    }
    return { status: res.status, ok: res.ok, body };
  } catch {
    return null;
  } finally {
    clear();
  }
}

/** The signed-in customer's name (null if unnamed), or null when signed out or on any failure. */
export async function fetchSession(): Promise<{ name: string | null } | null> {
  const r = await call("/api/auth/session", { method: "GET", cache: "no-store" });
  if (!r || !r.ok) return null;
  const user = r.body?.user;
  if (!user || typeof user !== "object") return null;
  const name = (user as Json).name;
  return { name: typeof name === "string" ? name : null };
}
