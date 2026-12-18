import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_SIGNED_OUT_EVENT,
  adminFetch,
  adminFetchBytes,
  lastAdminAnswerAt,
} from "./admin-api.ts";

function reply(status: number, body: unknown): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mockFetch(impl: (url: string, init: RequestInit) => Promise<Response>) {
  const fn = vi.fn(impl);
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("adminFetch: Retry-After", () => {
  const busy = (after: string) =>
    new Response('{"error":"busy"}', { status: 503, headers: { "Retry-After": after } });

  it("exposes the header's seconds on a failure, and nothing for a bad value", async () => {
    mockFetch(async () => busy("5"));
    expect(await adminFetch("/api/admin/x")).toEqual({
      ok: false,
      status: 503,
      error: "busy",
      data: { error: "busy" },
      retryAfterSec: 5,
    });
    mockFetch(async () => busy("soon"));
    expect(await adminFetch("/api/admin/x")).not.toHaveProperty("retryAfterSec");
  });
});

describe("adminFetch", () => {
  it("GETs same-origin with no cache and returns the JSON", async () => {
    const fn = mockFetch(async () => reply(200, { id: "u1" }));
    expect(await adminFetch<{ id: string }>("/api/admin/me")).toEqual({
      ok: true,
      data: { id: "u1" },
    });
    const [url, init] = fn.mock.calls[0]!;
    expect(url).toBe("/api/admin/me");
    expect(init).toMatchObject({ method: "GET", credentials: "same-origin", cache: "no-store" });
    expect(init.body).toBeUndefined();
  });

  it("sends a JSON body with its content type", async () => {
    const fn = mockFetch(async () => reply(200, {}));
    await adminFetch("/api/admin/x", { method: "POST", body: { a: 1 } });
    const init = fn.mock.calls[0]![1];
    expect(init.method).toBe("POST");
    expect(init.body).toBe('{"a":1}');
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
  });

  it("sends a raw Blob as is, with its own type", async () => {
    const fn = mockFetch(async () => reply(200, {}));
    const raw = new Blob(["abc"], { type: "image/webp" });
    await adminFetch("/api/admin/x", { method: "PUT", raw });
    const init = fn.mock.calls[0]![1];
    expect(init.body).toBe(raw);
    expect(init.headers).toEqual({ "Content-Type": "image/webp" });
  });

  it("an empty 204 is ok with null data", async () => {
    mockFetch(async () => new Response(null, { status: 204 }));
    expect(await adminFetch("/api/auth/logout", { method: "POST" })).toEqual({
      ok: true,
      data: null,
    });
  });

  it("an error status carries the error code and the body", async () => {
    mockFetch(async () => reply(409, { error: "stale", order: { rev: 3 } }));
    expect(await adminFetch("/api/admin/x", { method: "PATCH", body: {} })).toEqual({
      ok: false,
      status: 409,
      error: "stale",
      data: { error: "stale", order: { rev: 3 } },
    });
  });

  it("an error with no JSON body still answers, never throws", async () => {
    mockFetch(async () => new Response("<html>bad gateway</html>", { status: 502 }));
    expect(await adminFetch("/api/admin/x")).toEqual({ ok: false, status: 502, error: "network" });
  });

  it("a 2xx that is not JSON is a network error", async () => {
    mockFetch(async () => new Response("<html>proxy</html>", { status: 200 }));
    expect(await adminFetch("/api/admin/x")).toEqual({ ok: false, status: 0, error: "network" });
  });

  it("a thrown fetch is a network error", async () => {
    mockFetch(async () => {
      throw new TypeError("failed to fetch");
    });
    expect(await adminFetch("/api/admin/x")).toEqual({ ok: false, status: 0, error: "network" });
  });

  it("gives up after 15 s: { ok: false, status: 0, error: 'network' }", async () => {
    vi.useFakeTimers();
    mockFetch(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener("abort", () => reject(new DOMException("t", "AbortError")));
        }),
    );
    const pending = adminFetch("/api/admin/x");
    await vi.advanceTimersByTimeAsync(14_999);
    let settled = false;
    void pending.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ ok: false, status: 0, error: "network" });
  });

  it("gives a photo upload (a raw body) 60 s, not 15 (D24 Minor 5)", async () => {
    vi.useFakeTimers();
    mockFetch(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener("abort", () => reject(new DOMException("t", "AbortError")));
        }),
    );
    const photo = new Blob([new Uint8Array(8)], { type: "image/jpeg" });
    const pending = adminFetch("/api/admin/products/x/photos", { method: "POST", raw: photo });
    let settled = false;
    void pending.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(59_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ ok: false, status: 0, error: "network" });
  });

  it("a 401 dispatches ADMIN_SIGNED_OUT_EVENT once and still answers", async () => {
    const target = new EventTarget();
    vi.stubGlobal("window", target);
    const seen = vi.fn();
    target.addEventListener(ADMIN_SIGNED_OUT_EVENT, seen);
    mockFetch(async () => reply(401, { error: "unauthenticated" }));
    expect(await adminFetch("/api/admin/x")).toMatchObject({
      ok: false,
      status: 401,
      error: "unauthenticated",
    });
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("other statuses dispatch nothing", async () => {
    const target = new EventTarget();
    vi.stubGlobal("window", target);
    const seen = vi.fn();
    target.addEventListener(ADMIN_SIGNED_OUT_EVENT, seen);
    mockFetch(async () => reply(403, { error: "forbidden" }));
    await adminFetch("/api/admin/x");
    expect(seen).not.toHaveBeenCalled();
  });
});

describe("adminFetchBytes", () => {
  it("returns the bytes and the response's own type, same-origin, uncached, no referrer", async () => {
    const fn = mockFetch(
      async () =>
        new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "image/webp" } }),
    );
    const res = await adminFetchBytes("/api/admin/prescriptions/a/file");
    expect(res.ok && new Uint8Array(res.data.bytes)).toEqual(new Uint8Array([1, 2, 3]));
    expect(res.ok && res.data.type).toBe("image/webp");
    expect(fn.mock.calls[0]![1]).toMatchObject({
      credentials: "same-origin",
      cache: "no-store",
      referrerPolicy: "no-referrer",
    });
  });

  it("answers an error status without a throw, and signals sign-out on 401", async () => {
    mockFetch(async () => reply(404, { error: "not_found" }));
    expect(await adminFetchBytes("/x")).toEqual({ ok: false, status: 404, error: "not_found" });
    const target = new EventTarget();
    vi.stubGlobal("window", target);
    const signedOut = vi.fn();
    target.addEventListener(ADMIN_SIGNED_OUT_EVENT, signedOut);
    mockFetch(async () => reply(401, { error: "unauthorized" }));
    await adminFetchBytes("/x");
    expect(signedOut).toHaveBeenCalledTimes(1);
  });

  it("tells 403, 404, 429 and 5xx apart, from the body's code or else the status", async () => {
    mockFetch(async () => reply(429, { error: "rate_limited" }));
    expect(await adminFetchBytes("/x")).toEqual({ ok: false, status: 429, error: "rate_limited" });
    mockFetch(async () => new Response("<html>", { status: 429 }));
    expect(await adminFetchBytes("/x")).toMatchObject({ status: 429, error: "rate_limited" });
    mockFetch(async () => new Response("", { status: 403 }));
    expect(await adminFetchBytes("/x")).toMatchObject({ status: 403, error: "forbidden" });
    mockFetch(async () => new Response("", { status: 502 }));
    expect(await adminFetchBytes("/x")).toMatchObject({ status: 502, error: "server" });
    mockFetch(async () => new Response("", { status: 418 }));
    expect(await adminFetchBytes("/x")).toMatchObject({ status: 418, error: "network" });
  });

  it("turns a transport failure into network", async () => {
    mockFetch(async () => Promise.reject(new TypeError("offline")));
    expect(await adminFetchBytes("/x")).toEqual({ ok: false, status: 0, error: "network" });
  });
});

describe("lastAdminAnswerAt: when the server last heard from this tab", () => {
  it("moves on every answer, failures included, and not when nothing answered", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-12T09:00:00Z") });
    mockFetch(async () => reply(404, { error: "not_found" }));
    await adminFetch("/api/admin/x");
    expect(lastAdminAnswerAt()).toBe(Date.parse("2026-12-12T09:00:00Z"));
    vi.setSystemTime(new Date("2026-12-12T09:10:00Z"));
    mockFetch(async () => {
      throw new TypeError("offline");
    });
    await adminFetch("/api/admin/x");
    await adminFetchBytes("/api/admin/prescriptions/x/file");
    expect(lastAdminAnswerAt()).toBe(Date.parse("2026-12-12T09:00:00Z"));
    mockFetch(async () => new Response(new Uint8Array([1]), { status: 200 }));
    await adminFetchBytes("/api/admin/prescriptions/x/file");
    expect(lastAdminAnswerAt()).toBe(Date.parse("2026-12-12T09:10:00Z"));
  });
});
