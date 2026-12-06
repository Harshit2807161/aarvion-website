import { describe, expect, it, vi } from "vitest";
import { fakeFetch, type FakeReply } from "../../../tests/helpers/notify";
import { createMsg91Sms } from "./msg91-sms";
import { ProviderError } from "./provider-error";

// Fake values generated for tests only; no real MSG91 key exists in the repo.
const CFG = {
  authKey: "test_auth_key_0123456789",
  senderId: "AARVON",
  templates: { otp: "otpTemplate0001", order_placed: "orderPlaced0001" },
};
const ORDER_PLACED = {
  to: "+919876543210",
  templateId: "order_placed" as const,
  vars: { number: "AAR-2611-00042", link: "https://x.test/order/AAR-2611-00042" },
};

function sms(...replies: FakeReply[]) {
  const f = fakeFetch(...replies);
  return { provider: createMsg91Sms({ ...CFG, fetchImpl: f.fetch }), requests: f.requests };
}

async function failure(p: Promise<unknown>): Promise<ProviderError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ProviderError);
  return err as ProviderError;
}

describe("createMsg91Sms", () => {
  it("is kind msg91", () => {
    expect(sms({ status: 200 }).provider.kind).toBe("msg91");
  });

  it("posts the flow request and returns the MSG91 message id", async () => {
    const { provider, requests } = sms({ status: 200, json: { type: "success", message: "abc" } });
    await expect(provider.send(ORDER_PLACED)).resolves.toEqual({ providerMessageId: "abc" });
    expect(requests).toHaveLength(1);
    const req = requests[0]!;
    expect(req.url).toBe("https://control.msg91.com/api/v5/flow");
    expect(req.method).toBe("POST");
    expect(req.headers.authkey).toBe(CFG.authKey);
    expect(req.headers["content-type"]).toBe("application/json");
    expect(req.body).toEqual({
      template_id: "orderPlaced0001",
      sender: "AARVON",
      short_url: "0",
      recipients: [
        {
          mobiles: "919876543210",
          number: "AAR-2611-00042",
          link: "https://x.test/order/AAR-2611-00042",
        },
      ],
    });
  });

  it.each([
    [500, "retryable"],
    [429, "retryable"],
    [408, "retryable"],
    [401, "permanent"],
    [400, "permanent"],
  ] as const)("maps HTTP %i to %s", async (status, code) => {
    const { provider } = sms({ status, json: { type: "error", message: "+919876543210 x" } });
    const err = await failure(provider.send(ORDER_PLACED));
    expect(err.code).toBe(code);
    expect(err.status).toBe(status);
    expect(String(err)).not.toContain("9876543210");
  });

  it("cancels the body of a non-2xx response instead of leaving it unread", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({ cancel });
    const provider = createMsg91Sms({
      ...CFG,
      fetchImpl: (async () => new Response(body, { status: 502 })) as typeof fetch,
    });
    await failure(provider.send(ORDER_PLACED));
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("treats a 200 with type error as permanent and never carries the body", async () => {
    const { provider } = sms({
      status: 200,
      json: { type: "error", message: "+919876543210 invalid" },
    });
    const err = await failure(provider.send(ORDER_PLACED));
    expect(err.code).toBe("permanent");
    expect(String(err)).not.toContain("9876543210");
    expect(err.message).not.toContain("9876543210");
    expect(err.message).not.toContain("invalid");
  });

  it("treats an unreadable 200 as permanent, so an SMS that may have gone is never resent", async () => {
    const { provider } = sms({ status: 200, json: { unexpected: true } });
    expect((await failure(provider.send(ORDER_PLACED))).code).toBe("permanent");
  });

  // A connection failure was very likely not sent; a timeout may have been (outcome unknown).
  // Both stay retryable, and the reason tells the sender (N6) which one it was.
  it("treats a connection failure as retryable network, keeping nothing from the cause", async () => {
    const cause = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    const { provider } = sms({
      reject: new TypeError("fetch failed for +919876543210", { cause }),
    });
    const err = await failure(provider.send(ORDER_PLACED));
    expect(err.code).toBe("retryable");
    expect(err.message).toBe("network");
    expect(err.status).toBeUndefined();
    expect(String(err)).not.toContain("9876543210");
    expect(err.cause).toBeUndefined();
  });

  it("treats a DNS failure as retryable network", async () => {
    const cause = Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
    const { provider } = sms({ reject: new TypeError("fetch failed", { cause }) });
    const err = await failure(provider.send(ORDER_PLACED));
    expect(err.code).toBe("retryable");
    expect(err.message).toBe("network");
  });

  it.each([
    ["the 10 s timeout", new DOMException("timed out", "TimeoutError")],
    ["an abort", new DOMException("aborted", "AbortError")],
  ])("treats %s as retryable timeout", async (_l, reject) => {
    const { provider } = sms({ reject });
    const err = await failure(provider.send(ORDER_PLACED));
    expect(err.code).toBe("retryable");
    expect(err.message).toBe("timeout");
    expect(err.status).toBeUndefined();
  });

  it("sends each request with an abort signal", async () => {
    let signal: AbortSignal | null | undefined;
    const provider = createMsg91Sms({
      ...CFG,
      fetchImpl: (async (_u: RequestInfo | URL, init?: RequestInit) => {
        signal = init?.signal;
        return Response.json({ type: "success", message: "m" });
      }) as typeof fetch,
    });
    await provider.send(ORDER_PLACED);
    expect(signal).toBeInstanceOf(AbortSignal);
  });

  it("refuses a template with no configured id as permanent no_template, without a request", async () => {
    const { provider, requests } = sms({ status: 200, json: { type: "success", message: "x" } });
    const err = await failure(provider.send({ ...ORDER_PLACED, templateId: "delivered" }));
    expect(err.code).toBe("permanent");
    expect(err.message).toBe("no_template");
    expect(requests).toHaveLength(0);
  });

  it.each(["9876543210", "+91987654321", "+15551234567", "+91 9876543210"])(
    "refuses the recipient %j as permanent bad_recipient, without a request",
    async (to) => {
      const { provider, requests } = sms({ status: 200 });
      const err = await failure(provider.send({ ...ORDER_PLACED, to }));
      expect(err.code).toBe("permanent");
      expect(err.message).toBe("bad_recipient");
      expect(requests).toHaveLength(0);
    },
  );

  it.each([
    [{ number: "AAR-2611-00042" }],
    [{ number: "AAR-2611-00042", link: "https://x.test/order/AAR-2611-00042", mobiles: "91x" }],
  ])("refuses vars that do not match the template as permanent bad_vars (%j)", async (vars) => {
    const { provider, requests } = sms({ status: 200 });
    const err = await failure(provider.send({ ...ORDER_PLACED, vars }));
    expect(err.message).toBe("bad_vars");
    expect(requests).toHaveLength(0);
  });
});
