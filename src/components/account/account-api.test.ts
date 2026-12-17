import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  downloadExport,
  fetchProfile,
  getDeletionRequest,
  requestDeletion,
  saveName,
  sendChannelCode,
  setMarketing,
  verifyChannelCode,
} from "./account-api";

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

describe("account api: sendChannelCode", () => {
  it("POSTs the server's channel name (mobile is phone) and the identifier", async () => {
    fetchMock.mockResolvedValue(reply(200, { ok: true, resendAfterSec: 30 }));
    expect(await sendChannelCode("mobile", "9876543210")).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/account/channels/send");
    expect(init).toMatchObject({ method: "POST", credentials: "same-origin" });
    expect(JSON.parse(init.body)).toEqual({ channel: "phone", identifier: "9876543210" });
    await sendChannelCode("email", "a@b.co");
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toEqual({
      channel: "email",
      identifier: "a@b.co",
    });
  });

  it("a 200 that is not { ok: true } is network", async () => {
    fetchMock.mockResolvedValue(reply(200, { fine: 1 }));
    expect(await sendChannelCode("email", "a@b.co")).toEqual({ ok: false, error: "network" });
  });

  it("maps each route code, with the wait on a 429", async () => {
    const cases: [number, Record<string, unknown>, string][] = [
      [400, { error: "invalid_identifier" }, "invalid_identifier"],
      [403, { error: "reauth_required" }, "reauth_required"],
      [403, { error: "staff_account" }, "staff_account"],
      [409, { error: "unchanged" }, "unchanged"],
      [503, { error: "delivery_failed" }, "delivery_failed"],
      [401, { error: "unauthenticated" }, "unauthenticated"],
      [403, { error: "forbidden" }, "network"],
      [500, { error: "internal_error" }, "network"],
    ];
    for (const [status, body, error] of cases) {
      fetchMock.mockResolvedValueOnce(reply(status, body));
      expect(await sendChannelCode("email", "a@b.co")).toEqual({ ok: false, error });
    }
    fetchMock.mockResolvedValueOnce(reply(429, { error: "resend_cooldown", retryAfterSec: 20 }));
    expect(await sendChannelCode("email", "a@b.co")).toEqual({
      ok: false,
      error: "resend_cooldown",
      retryAfterSec: 20,
    });
    fetchMock.mockResolvedValueOnce(reply(429, { error: "rate_limited", retryAfterSec: 120 }));
    expect(await sendChannelCode("email", "a@b.co")).toEqual({
      ok: false,
      error: "rate_limited",
      retryAfterSec: 120,
    });
  });

  it("a thrown fetch is network", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    expect(await sendChannelCode("email", "a@b.co")).toEqual({ ok: false, error: "network" });
  });
});

describe("account api: verifyChannelCode", () => {
  it("POSTs channel, identifier and code, and returns the change and the profile", async () => {
    fetchMock.mockResolvedValue(reply(200, { change: "changed", profile: PROFILE }));
    expect(await verifyChannelCode("mobile", "9876543210", "123456")).toEqual({
      ok: true,
      change: "changed",
      profile: PROFILE,
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/account/channels/verify");
    expect(JSON.parse(init.body)).toEqual({
      channel: "phone",
      identifier: "9876543210",
      code: "123456",
    });
  });

  it("a 200 without a known change or a profile is network", async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { change: "moved", profile: PROFILE }));
    expect(await verifyChannelCode("email", "a@b.co", "123456")).toEqual({
      ok: false,
      error: "network",
    });
    fetchMock.mockResolvedValueOnce(reply(200, { change: "added" }));
    expect(await verifyChannelCode("email", "a@b.co", "123456")).toEqual({
      ok: false,
      error: "network",
    });
  });

  it("maps invalid_code, identifier_taken, reauth_required and the 429 codes", async () => {
    const cases: [number, Record<string, unknown>, Record<string, unknown>][] = [
      [400, { error: "invalid_code" }, { error: "invalid_code" }],
      [409, { error: "identifier_taken" }, { error: "identifier_taken" }],
      [403, { error: "reauth_required" }, { error: "reauth_required" }],
      [401, { error: "unauthenticated" }, { error: "unauthenticated" }],
      [
        429,
        { error: "too_many_attempts", retryAfterSec: 3600 },
        { error: "too_many_attempts", retryAfterSec: 3600 },
      ],
      [
        429,
        { error: "rate_limited", retryAfterSec: 60 },
        { error: "rate_limited", retryAfterSec: 60 },
      ],
    ];
    for (const [status, body, want] of cases) {
      fetchMock.mockResolvedValueOnce(reply(status, body));
      expect(await verifyChannelCode("email", "a@b.co", "123456")).toEqual({ ok: false, ...want });
    }
  });
});

describe("account api: setMarketing", () => {
  it("PUTs { optedIn } and returns the profile", async () => {
    expect(await setMarketing(true)).toEqual({ ok: true, profile: PROFILE });
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/account/consents/marketing");
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({
      method: "PUT",
      body: JSON.stringify({ optedIn: true }),
    });
  });

  it("maps 409 no_consent_record, 401, 429 and anything else", async () => {
    fetchMock.mockResolvedValueOnce(reply(409, { error: "no_consent_record" }));
    expect(await setMarketing(false)).toEqual({ ok: false, error: "no_consent_record" });
    fetchMock.mockResolvedValueOnce(reply(401, { error: "unauthenticated" }));
    expect(await setMarketing(false)).toEqual({ ok: false, error: "unauthenticated" });
    fetchMock.mockResolvedValueOnce(reply(429, { error: "rate_limited", retryAfterSec: 60 }));
    expect(await setMarketing(false)).toEqual({
      ok: false,
      error: "rate_limited",
      retryAfterSec: 60,
    });
    fetchMock.mockResolvedValueOnce(reply(500, { error: "internal_error" }));
    expect(await setMarketing(false)).toEqual({ ok: false, error: "network" });
    fetchMock.mockResolvedValueOnce(reply(200, { profile: { name: 5 } }));
    expect(await setMarketing(false)).toEqual({ ok: false, error: "network" });
  });
});

describe("account api: downloadExport", () => {
  const file = (headers: Record<string, string> = {}) =>
    new Response('{"format":"aarvion-export-v1"}', {
      status: 200,
      headers: { "Content-Type": "application/json", ...headers },
    });

  it("returns the blob and the filename the server names", async () => {
    fetchMock.mockResolvedValueOnce(
      file({ "Content-Disposition": 'attachment; filename="aarvion-data-2026-11-30.json"' }),
    );
    const r = await downloadExport();
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.filename).toBe("aarvion-data-2026-11-30.json");
      expect(await r.blob.text()).toBe('{"format":"aarvion-export-v1"}');
    }
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/account/privacy/export");
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: "GET", cache: "no-store" });
  });

  it("has its own, longer timeout than the other calls", async () => {
    vi.useFakeTimers();
    let signal!: AbortSignal;
    fetchMock.mockImplementationOnce((_u: string, init: RequestInit) => {
      signal = init.signal as AbortSignal;
      return new Promise(() => {});
    });
    void downloadExport();
    await vi.advanceTimersByTimeAsync(15_001);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(signal.aborted).toBe(true);
    vi.useRealTimers();
  });

  it("falls back to aarvion-data.json without a usable name", async () => {
    for (const cd of [undefined, "attachment", 'attachment; filename="../../x.json"']) {
      fetchMock.mockResolvedValueOnce(file(cd ? { "Content-Disposition": cd } : {}));
      const r = await downloadExport();
      expect(r.ok && r.filename).toBe("aarvion-data.json");
    }
  });

  it("maps 401, 429 with its wait, 409 export_too_large and the rest", async () => {
    fetchMock.mockResolvedValueOnce(reply(401, { error: "unauthenticated" }));
    expect(await downloadExport()).toEqual({ ok: false, error: "unauthenticated" });
    fetchMock.mockResolvedValueOnce(reply(429, { error: "rate_limited", retryAfterSec: 3600 }));
    expect(await downloadExport()).toEqual({
      ok: false,
      error: "rate_limited",
      retryAfterSec: 3600,
    });
    fetchMock.mockResolvedValueOnce(reply(409, { error: "export_too_large" }));
    expect(await downloadExport()).toEqual({ ok: false, error: "export_too_large" });
    fetchMock.mockResolvedValueOnce(reply(403, { error: "cross_site" }));
    expect(await downloadExport()).toEqual({ ok: false, error: "network" });
    fetchMock.mockResolvedValueOnce(reply(500, { error: "internal_error" }));
    expect(await downloadExport()).toEqual({ ok: false, error: "network" });
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    expect(await downloadExport()).toEqual({ ok: false, error: "network" });
  });
});

describe("account api: deletion request", () => {
  const OPEN = {
    id: "a".repeat(24),
    status: "open",
    reason: null,
    createdAt: "2026-12-01T05:00:00.000Z",
    closedAt: null,
  };

  it("getDeletionRequest returns the latest request, or null", async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { request: OPEN }));
    expect(await getDeletionRequest()).toEqual({ ok: true, request: OPEN });
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/account/privacy/delete-request");
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: "GET", cache: "no-store" });
    fetchMock.mockResolvedValueOnce(reply(200, { request: null }));
    expect(await getDeletionRequest()).toEqual({ ok: true, request: null });
  });

  it("getDeletionRequest refuses a shape it does not know", async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { request: { ...OPEN, status: "weird" } }));
    expect(await getDeletionRequest()).toEqual({ ok: false, error: "network" });
    fetchMock.mockResolvedValueOnce(reply(200, {}));
    expect(await getDeletionRequest()).toEqual({ ok: false, error: "network" });
    fetchMock.mockResolvedValueOnce(reply(401, { error: "unauthenticated" }));
    expect(await getDeletionRequest()).toEqual({ ok: false, error: "unauthenticated" });
  });

  it("requestDeletion POSTs with no body; 201 and 200 are both ok", async () => {
    fetchMock.mockResolvedValueOnce(reply(201, { id: OPEN.id, status: "open" }));
    expect(await requestDeletion()).toEqual({ ok: true });
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: "POST" });
    expect(fetchMock.mock.calls[0]![1].body).toBeUndefined();
    fetchMock.mockResolvedValueOnce(reply(200, { id: OPEN.id, status: "open" }));
    expect(await requestDeletion()).toEqual({ ok: true });
  });

  it("requestDeletion maps 401, 429 and anything else", async () => {
    fetchMock.mockResolvedValueOnce(reply(401, { error: "unauthenticated" }));
    expect(await requestDeletion()).toEqual({ ok: false, error: "unauthenticated" });
    fetchMock.mockResolvedValueOnce(reply(429, { error: "rate_limited", retryAfterSec: 7200 }));
    expect(await requestDeletion()).toEqual({
      ok: false,
      error: "rate_limited",
      retryAfterSec: 7200,
    });
    fetchMock.mockResolvedValueOnce(reply(403, { error: "forbidden" }));
    expect(await requestDeletion()).toEqual({ ok: false, error: "network" });
    fetchMock.mockResolvedValueOnce(reply(200, { nope: 1 }));
    expect(await requestDeletion()).toEqual({ ok: false, error: "network" });
  });
});
