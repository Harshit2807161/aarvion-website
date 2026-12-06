import { describe, expect, it, vi } from "vitest";
import { fakeFetch, type FakeReply } from "../../../tests/helpers/notify";
import { ProviderError } from "./provider-error";
import { createResendEmail } from "./resend-email";

// Fake values generated for tests only; no real Resend key exists in the repo.
const CFG = { apiKey: "re_test_0123456789abcdef", from: "Aarvion <orders@aarvion.test>" };
const KEY = "order:0123456789abcdef01234567:0:email";
const MSG = {
  to: "asha@example.com",
  subject: "Order AAR-2611-00042 received",
  html: "<p>Hi</p>",
  text: "Hi",
  idempotencyKey: KEY,
};

function email(replyTo: string | null, ...replies: FakeReply[]) {
  const f = fakeFetch(...replies);
  return {
    provider: createResendEmail({ ...CFG, replyTo, fetchImpl: f.fetch }),
    requests: f.requests,
  };
}

async function failure(p: Promise<unknown>): Promise<ProviderError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ProviderError);
  return err as ProviderError;
}

describe("createResendEmail", () => {
  it("is kind resend, and not a test sender on a verified domain", () => {
    const { provider } = email(null, { status: 200 });
    expect(provider.kind).toBe("resend");
    expect(provider.testSender).toBe(false);
  });

  it.each(["Aarvion <onboarding@resend.dev>", "Aarvion <x@mail.resend.dev>"])(
    "flags %j as the Resend test sender",
    (from) => {
      expect(createResendEmail({ ...CFG, from, replyTo: null }).testSender).toBe(true);
    },
  );

  it("posts the email with Bearer auth and the idempotency key, and returns the id", async () => {
    const { provider, requests } = email(null, { status: 200, json: { id: "em_1" } });
    await expect(provider.send(MSG)).resolves.toEqual({ providerMessageId: "em_1" });
    expect(requests).toHaveLength(1);
    const req = requests[0]!;
    expect(req.url).toBe("https://api.resend.com/emails");
    expect(req.method).toBe("POST");
    expect(req.headers.authorization).toBe(`Bearer ${CFG.apiKey}`);
    expect(req.headers["idempotency-key"]).toBe(KEY);
    expect(req.headers["content-type"]).toBe("application/json");
    expect(req.body).toEqual({
      from: CFG.from,
      to: ["asha@example.com"],
      subject: MSG.subject,
      html: MSG.html,
      text: MSG.text,
    });
  });

  it("adds reply_to when configured, and sends no idempotency key when none is given", async () => {
    const { provider, requests } = email("help@aarvion.test", {
      status: 200,
      json: { id: "em_2" },
    });
    const { idempotencyKey: _k, ...noKey } = MSG;
    void _k;
    await provider.send(noKey);
    expect(requests[0]!.body).toMatchObject({ reply_to: "help@aarvion.test" });
    expect(requests[0]!.headers["idempotency-key"]).toBeUndefined();
  });

  it.each([
    [422, "permanent"],
    [403, "permanent"],
    [409, "permanent"],
    [400, "permanent"],
    [429, "retryable"],
    [503, "retryable"],
    [502, "retryable"],
  ] as const)("maps HTTP %i to %s without the recipient", async (status, code) => {
    const { provider } = email(null, {
      status,
      json: { name: "validation_error", message: "Invalid `to` field: asha@example.com" },
    });
    const err = await failure(provider.send(MSG));
    expect(err.code).toBe(code);
    expect(err.status).toBe(status);
    expect(String(err)).not.toContain("asha");
    expect(err.message).not.toContain("example.com");
  });

  it("names a 409 idempotency conflict: the key was used, so the email has likely gone", async () => {
    const { provider } = email(null, { status: 409, json: { name: "invalid_idempotent_request" } });
    const err = await failure(provider.send(MSG));
    expect(err.code).toBe("permanent");
    expect(err.status).toBe(409);
    expect(err.message).toBe("idempotency_conflict");
  });

  it("cancels the body of a non-2xx response instead of leaving it unread", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({ cancel });
    const provider = createResendEmail({
      ...CFG,
      replyTo: null,
      fetchImpl: (async () => new Response(body, { status: 503 })) as typeof fetch,
    });
    await failure(provider.send(MSG));
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("treats a 200 without an id as permanent (it may have been accepted)", async () => {
    const { provider } = email(null, { status: 200, json: { ok: true } });
    expect((await failure(provider.send(MSG))).code).toBe("permanent");
  });

  it("treats a connection failure as retryable network, keeping nothing from the cause", async () => {
    const { provider } = email(null, { reject: new TypeError("fetch failed asha@example.com") });
    const err = await failure(provider.send(MSG));
    expect(err.code).toBe("retryable");
    expect(err.message).toBe("network");
    expect(err.status).toBeUndefined();
    expect(err.cause).toBeUndefined();
    expect(String(err)).not.toContain("asha");
  });

  it.each([
    ["the 10 s timeout", new DOMException("timed out", "TimeoutError")],
    ["an abort", new DOMException("aborted", "AbortError")],
  ])("treats %s as retryable timeout", async (_l, reject) => {
    const { provider } = email(null, { reject });
    const err = await failure(provider.send(MSG));
    expect(err.code).toBe("retryable");
    expect(err.message).toBe("timeout");
  });

  it("sends each request with an abort signal", async () => {
    let signal: AbortSignal | null | undefined;
    const provider = createResendEmail({
      ...CFG,
      replyTo: null,
      fetchImpl: (async (_u: RequestInfo | URL, init?: RequestInit) => {
        signal = init?.signal;
        return Response.json({ id: "em_3" });
      }) as typeof fetch,
    });
    await provider.send(MSG);
    expect(signal).toBeInstanceOf(AbortSignal);
  });
});
