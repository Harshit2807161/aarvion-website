import { afterEach, describe, expect, it, vi } from "vitest";
import { ADMIN_SIGNED_OUT_EVENT, adminFetch } from "./admin-api.ts";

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
