import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchProfile, saveName } from "./account-api";

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
const PROFILE = {
  name: "Asha Rao",
  phone: { value: "+919876543210", verifiedAt: "2026-11-01T00:00:00.000Z" },
  email: null,
  consents: null,
};

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () => reply(200, { profile: PROFILE }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("account api: fetchProfile", () => {
  it("returns the profile on 200 and asks GET /api/account/profile, uncached", async () => {
    expect(await fetchProfile()).toEqual({ ok: true, profile: PROFILE });
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/account/profile");
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
    });
  });

  it("a 401 is unauthenticated", async () => {
    fetchMock.mockResolvedValue(reply(401, { error: "unauthenticated" }));
    expect(await fetchProfile()).toEqual({ ok: false, error: "unauthenticated" });
  });

  it("a 429 body is rate_limited with its wait, and without one when the body has none", async () => {
    fetchMock.mockResolvedValueOnce(reply(429, { error: "rate_limited", retryAfterSec: 90 }));
    expect(await fetchProfile()).toEqual({ ok: false, error: "rate_limited", retryAfterSec: 90 });
    fetchMock.mockResolvedValueOnce(reply(429, { error: "rate_limited", retryAfterSec: "soon" }));
    expect(await fetchProfile()).toEqual({ ok: false, error: "rate_limited" });
    fetchMock.mockResolvedValueOnce(reply(429, { error: "rate_limited" }));
    expect(await fetchProfile()).toEqual({ ok: false, error: "rate_limited" });
  });

  it("a timeout, a thrown fetch, a non-JSON body, a 5xx and a 200 without a profile are network", async () => {
    fetchMock.mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));
    expect(await fetchProfile()).toEqual({ ok: false, error: "network" });
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    expect(await fetchProfile()).toEqual({ ok: false, error: "network" });
    fetchMock.mockResolvedValueOnce(reply(200, "<html>"));
    expect(await fetchProfile()).toEqual({ ok: false, error: "network" });
    fetchMock.mockResolvedValueOnce(reply(500, { error: "internal_error" }));
    expect(await fetchProfile()).toEqual({ ok: false, error: "network" });
    fetchMock.mockResolvedValueOnce(reply(200, { profile: { name: 5 } }));
    expect(await fetchProfile()).toEqual({ ok: false, error: "network" });
  });

  it("keeps the 15 s timeout when the caller passes a signal, and follows the caller's abort", async () => {
    const ctl = new AbortController();
    let sent!: AbortSignal;
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          sent = init.signal!;
          sent.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    const pending = fetchProfile(ctl.signal);
    await vi.waitFor(() => expect(sent).toBeDefined());
    expect(sent).not.toBe(ctl.signal); // combined with the timeout, not replaced by the caller's
    expect(sent.aborted).toBe(false);
    ctl.abort();
    expect(await pending).toEqual({ ok: false, error: "network" });
    expect(sent.aborted).toBe(true);
  });

  it("times out after 15 s without the caller's signal doing anything", async () => {
    vi.useFakeTimers();
    try {
      let sent!: AbortSignal;
      fetchMock.mockImplementation(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            sent = init.signal!;
            sent.addEventListener("abort", () => reject(new DOMException("t", "TimeoutError")));
          }),
      );
      const pending = fetchProfile(new AbortController().signal);
      await vi.advanceTimersByTimeAsync(15_001);
      expect(await pending).toEqual({ ok: false, error: "network" });
      expect(sent.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("an already-aborted signal makes no request", async () => {
    const ctl = new AbortController();
    ctl.abort();
    expect(await fetchProfile(ctl.signal)).toEqual({ ok: false, error: "network" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("account api: saveName", () => {
  it("PATCHes { name } as JSON and returns the profile", async () => {
    expect(await saveName("Asha Rao")).toEqual({ ok: true, profile: PROFILE });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/account/profile");
    expect(init).toMatchObject({ method: "PATCH", credentials: "same-origin" });
    expect(init.headers).toMatchObject({ "Content-Type": "application/json" });
    expect(JSON.parse(init.body)).toEqual({ name: "Asha Rao" });
  });

  it("maps 400 to invalid_request, 401 to unauthenticated and 429 to rate_limited", async () => {
    fetchMock.mockResolvedValueOnce(reply(400, { error: "invalid_request" }));
    expect(await saveName("A")).toEqual({ ok: false, error: "invalid_request" });
    fetchMock.mockResolvedValueOnce(reply(401, { error: "unauthenticated" }));
    expect(await saveName("Asha")).toEqual({ ok: false, error: "unauthenticated" });
    fetchMock.mockResolvedValueOnce(reply(429, { error: "rate_limited", retryAfterSec: 600 }));
    expect(await saveName("Asha")).toEqual({
      ok: false,
      error: "rate_limited",
      retryAfterSec: 600,
    });
  });

  it("anything else, including a thrown fetch, is network", async () => {
    fetchMock.mockResolvedValueOnce(reply(403, { error: "forbidden" }));
    expect(await saveName("Asha")).toEqual({ ok: false, error: "network" });
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    expect(await saveName("Asha")).toEqual({ ok: false, error: "network" });
  });
});
