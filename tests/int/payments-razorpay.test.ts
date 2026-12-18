import { createHmac, randomBytes } from "node:crypto";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { isPaid } from "@/server/payments/paid";
import { GatewayError } from "@/server/providers/types";
import { createRazorpay } from "@/server/providers/razorpay";
import { runGatewayContract } from "../helpers/payment-contract";
import {
  RAZORPAY_BASE,
  msPay,
  newRazorpayState,
  razorpayHandlers,
  type RazorpayState,
} from "../helpers/razorpay-msw";

const hex = (n: number) => randomBytes(n).toString("hex");
const keyId = `rzp_test_${hex(7)}`;
const keySecret = hex(16);
const webhookSecret = hex(16);
const env = {
  RAZORPAY_KEY_ID: keyId,
  RAZORPAY_KEY_SECRET: keySecret,
  RAZORPAY_WEBHOOK_SECRET: webhookSecret,
};

let state: RazorpayState;
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterAll(() => server.close());
beforeEach(() => {
  state = newRazorpayState(keyId, keySecret);
  server.use(...razorpayHandlers(state));
});
afterEach(() => {
  server.resetHandlers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const gatewayOf = () => createRazorpay(env as never);

runGatewayContract("razorpay", async () => {
  state = newRazorpayState(keyId, keySecret);
  server.use(...razorpayHandlers(state));
  const gateway = gatewayOf();
  return {
    gateway,
    pay: async (gatewayOrderId, amountPaise, outcome = "captured") =>
      msPay(state, gatewayOrderId, amountPaise, outcome),
    signWebhook: (raw) => createHmac("sha256", webhookSecret).update(raw).digest("hex"),
  };
});

describe("Razorpay signature formats (known answers)", () => {
  // Fixed, obviously fake inputs. The digests were computed with `openssl dgst -sha256 -hmac`,
  // and are recomputed here with node:crypto, so neither depends on the adapter's own code.
  const fakeKeySecret = "fake_test_key_secret_0123456789";
  const fakeWebhookSecret = "fake_test_webhook_secret_0123456";
  const orderId = "order_IluGWxBm9U8zJ8";
  const paymentId = "pay_IH4NVgf4Dreq1l";
  const paymentSig = "ced0881ff2d1a6bb12affad956fc35f0875f74e60d5180ea4b6d977c9d68f75c";
  const rawBody =
    '{"event":"payment.captured","payload":{"payment":{"entity":{"id":"pay_IH4NVgf4Dreq1l"}}}}';
  const webhookSig = "df281d3e8ba15fc4f32de70f67596d5622ecce1e307858e72db45aeb4b8c99e2";
  const gw = createRazorpay({
    RAZORPAY_KEY_ID: "rzp_test_FAKEFAKEFAKE00",
    RAZORPAY_KEY_SECRET: fakeKeySecret,
    RAZORPAY_WEBHOOK_SECRET: fakeWebhookSecret,
  } as never);

  it("the digests are the published formats", () => {
    expect(
      createHmac("sha256", fakeKeySecret).update(`${orderId}|${paymentId}`).digest("hex"),
    ).toBe(paymentSig);
    expect(createHmac("sha256", fakeWebhookSecret).update(rawBody).digest("hex")).toBe(webhookSig);
  });

  it("verifies HMAC-SHA256(key_secret, order_id|payment_id) in lowercase hex", () => {
    const check = (signature: string, o = orderId, p = paymentId) =>
      gw.verifyPaymentSignature({ orderId: o, paymentId: p, signature });
    expect(check(paymentSig)).toBe(true);
    expect(check(paymentSig.toUpperCase())).toBe(false);
    expect(check(paymentSig, paymentId, orderId)).toBe(false);
    // The webhook digest is not a payment signature.
    expect(check(webhookSig)).toBe(false);
  });

  it("verifies HMAC-SHA256(webhook_secret, rawBody) over the exact bytes", () => {
    expect(gw.verifyWebhookSignature(rawBody, webhookSig)).toBe(true);
    expect(gw.verifyWebhookSignature(`${rawBody} `, webhookSig)).toBe(false);
    expect(gw.verifyWebhookSignature(rawBody, webhookSig.toUpperCase())).toBe(false);
    expect(gw.verifyWebhookSignature(rawBody, paymentSig)).toBe(false);
  });
});

describe("Razorpay refunds and partial refunds", () => {
  const paid = async (receipt = "r") => {
    const gw = gatewayOf();
    const { gatewayOrderId } = await gw.createOrder({ amountPaise: 45_000, receipt, notes: {} });
    return { gw, ...msPay(state, gatewayOrderId, 45_000) };
  };
  const posts = () => state.calls.filter((c) => c.method === "POST").length;

  it("returns a processed or pending refund with that receipt without a POST", async () => {
    const { gw, paymentId } = await paid();
    for (const status of ["processed", "pending"] as const) {
      state.refunds.clear();
      state.refunds.set("rfnd_E", {
        id: "rfnd_E",
        payment_id: paymentId,
        amount: 45_000,
        receipt: "rf_AAR-2611-00001",
        status,
      });
      state.calls.length = 0;
      const input = { paymentId, amountPaise: 45_000, receipt: "rf_AAR-2611-00001" };
      expect(await gw.refund(input)).toEqual({ refundId: "rfnd_E", status });
      expect(posts()).toBe(0);
    }
  });

  it("retries a failed refund under a numbered receipt, once, and then repeats find it", async () => {
    const { gw, paymentId } = await paid();
    state.refunds.set("rfnd_F", {
      id: "rfnd_F",
      payment_id: paymentId,
      amount: 45_000,
      receipt: "rf_AAR-2611-00001",
      status: "failed",
    });
    state.calls.length = 0;
    const input = { paymentId, amountPaise: 45_000, receipt: "rf_AAR-2611-00001" };
    const retry = await gw.refund(input);
    expect(retry.refundId).not.toBe("rfnd_F");
    expect(posts()).toBe(1);
    expect(state.refunds.get(retry.refundId)?.receipt).toBe("rf_AAR-2611-00001_2");
    expect(await gw.refund(input)).toEqual(retry);
    expect(posts()).toBe(1);
    // That one fails too: the next retry is `_3`.
    state.refunds.get(retry.refundId)!.status = "failed";
    state.payments.get(paymentId)!.status = "captured";
    const third = await gw.refund(input);
    expect(state.refunds.get(third.refundId)?.receipt).toBe("rf_AAR-2611-00001_3");
  });

  it("refuses a non-positive or fractional refund amount before any request", async () => {
    const { gw, paymentId } = await paid();
    state.calls.length = 0;
    for (const amountPaise of [0, -1, 450.5]) {
      await expect(gw.refund({ paymentId, amountPaise, receipt: "r" })).rejects.toMatchObject({
        code: "rejected",
      });
    }
    expect(state.calls).toEqual([]);
  });

  it("does not count a partly refunded captured payment as paid", async () => {
    const { gw, paymentId } = await paid();
    state.refunds.set("rfnd_P", {
      id: "rfnd_P",
      payment_id: paymentId,
      amount: 100,
      receipt: "dashboard",
      status: "processed",
    });
    const payment = await gw.fetchPayment(paymentId);
    expect(payment).toMatchObject({ status: "captured", amountRefundedPaise: 100 });
    expect(isPaid(payment, 45_000)).toBe(false);
  });
});

describe("Razorpay adapter", () => {
  it("identifies itself and exposes the public key id", () => {
    const gw = gatewayOf();
    expect(gw.kind).toBe("razorpay");
    expect(gw.publicKeyId).toBe(keyId);
  });

  it("sends the documented request shapes with Basic auth", async () => {
    const seen: { url: string; auth: string | null; body: unknown }[] = [];
    server.use(
      http.post(`${RAZORPAY_BASE}/orders`, async ({ request }) => {
        seen.push({
          url: request.url,
          auth: request.headers.get("authorization"),
          body: await request.json(),
        });
        return HttpResponse.json({ id: "order_X1", amount: 45_000 });
      }),
    );
    const out = await gatewayOf().createOrder({
      amountPaise: 45_000,
      receipt: "AAR-2611-00001",
      notes: { orderNumber: "AAR-2611-00001" },
    });
    expect(out).toEqual({ gatewayOrderId: "order_X1", amountPaise: 45_000 });
    expect(seen[0]?.auth).toBe(`Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`);
    expect(seen[0]?.body).toEqual({
      amount: 45_000,
      currency: "INR",
      receipt: "AAR-2611-00001",
      notes: { orderNumber: "AAR-2611-00001" },
    });
  });

  it("maps 503 to unavailable, 401 and 403 to auth and a network failure to unavailable", async () => {
    server.use(
      http.get(`${RAZORPAY_BASE}/payments/:id`, () => new HttpResponse(null, { status: 503 })),
    );
    await expect(gatewayOf().fetchPayment("pay_1")).rejects.toEqual(
      new GatewayError("unavailable"),
    );
    server.use(http.get(`${RAZORPAY_BASE}/payments/:id`, () => HttpResponse.error()));
    await expect(gatewayOf().fetchPayment("pay_1")).rejects.toEqual(
      new GatewayError("unavailable"),
    );
    const wrong = createRazorpay({ ...env, RAZORPAY_KEY_SECRET: hex(16) } as never);
    server.resetHandlers(...razorpayHandlers(state));
    await expect(wrong.fetchPayment("pay_1")).rejects.toEqual(new GatewayError("auth"));
    server.use(
      http.get(`${RAZORPAY_BASE}/payments/:id`, () => new HttpResponse(null, { status: 403 })),
    );
    await expect(gatewayOf().fetchPayment("pay_1")).rejects.toEqual(new GatewayError("auth"));
  });

  it("treats an unparseable or unexpected 200 body as unavailable", async () => {
    server.use(
      http.get(`${RAZORPAY_BASE}/payments/:id`, () => new HttpResponse("<html>", { status: 200 })),
    );
    await expect(gatewayOf().fetchPayment("pay_1")).rejects.toEqual(
      new GatewayError("unavailable"),
    );
    server.use(
      http.get(`${RAZORPAY_BASE}/payments/:id`, () =>
        HttpResponse.json({ id: "pay_1", order_id: "o", amount: 5, status: "weird" }),
      ),
    );
    await expect(gatewayOf().fetchPayment("pay_1")).rejects.toEqual(
      new GatewayError("unavailable"),
    );
  });

  it("gives up on a request that never answers after 10 s, as unavailable", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    server.use(http.get(`${RAZORPAY_BASE}/payments/:id`, () => new Promise<never>(() => {})));
    const result = gatewayOf()
      .fetchPayment("pay_1")
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(9_999);
    let settled = false;
    void result.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual(new GatewayError("unavailable"));
  });

  it("refuses a path id outside [A-Za-z0-9_]{1,64} before any request", async () => {
    const gw = gatewayOf();
    for (const bad of ["../x", "pay 1", "", "a".repeat(65), "pay_1/refunds"]) {
      await expect(gw.fetchPayment(bad)).rejects.toEqual(new GatewayError("rejected"));
      await expect(gw.fetchOrderPayments(bad)).rejects.toEqual(new GatewayError("rejected"));
      await expect(gw.fetchRefund(bad, "rfnd_1")).rejects.toEqual(new GatewayError("rejected"));
      await expect(gw.fetchRefund("pay_1", bad)).rejects.toEqual(new GatewayError("rejected"));
      await expect(gw.refund({ paymentId: bad, amountPaise: 100, receipt: "r" })).rejects.toEqual(
        new GatewayError("rejected"),
      );
    }
    expect(state.calls).toEqual([]);
  });

  it("refuses a non-positive or fractional order amount before any request", async () => {
    for (const amountPaise of [0, -1, 10.5]) {
      await expect(
        gatewayOf().createOrder({ amountPaise, receipt: "r", notes: {} }),
      ).rejects.toEqual(new GatewayError("rejected"));
    }
    expect(state.calls).toEqual([]);
  });

  it("posts the refund with the receipt and speed normal when none matches, and maps statuses", async () => {
    const bodies: unknown[] = [];
    const gw = gatewayOf();
    const { gatewayOrderId } = await gw.createOrder({
      amountPaise: 45_000,
      receipt: "r",
      notes: {},
    });
    const { paymentId } = msPay(state, gatewayOrderId, 45_000);
    server.use(
      http.post(`${RAZORPAY_BASE}/payments/:id/refund`, async ({ request, params }) => {
        bodies.push(await request.json());
        // Razorpay's refund entity always carries its payment_id (the adapter compares it).
        return HttpResponse.json({ id: "rfnd_N1", payment_id: params.id, status: "pending" });
      }),
    );
    expect(
      await gw.refund({ paymentId, amountPaise: 45_000, receipt: "rf_AAR-2611-00002" }),
    ).toEqual({
      refundId: "rfnd_N1",
      status: "pending",
    });
    expect(bodies).toEqual([{ amount: 45_000, receipt: "rf_AAR-2611-00002", speed: "normal" }]);
    for (const status of ["pending", "processed", "failed"] as const) {
      state.refunds.set("rfnd_S", {
        id: "rfnd_S",
        payment_id: paymentId,
        amount: 1,
        receipt: null,
        status,
      });
      expect(await gw.fetchRefund(paymentId, "rfnd_S")).toEqual({ refundId: "rfnd_S", status });
    }
  });

  it("refuses a refund the gateway reports for another payment (D24 Minor 7)", async () => {
    const gw = gatewayOf();
    const { gatewayOrderId } = await gw.createOrder({
      amountPaise: 45_000,
      receipt: "r",
      notes: {},
    });
    const { paymentId } = msPay(state, gatewayOrderId, 45_000);
    server.use(
      http.get(`${RAZORPAY_BASE}/payments/:id/refunds/:rid`, () =>
        HttpResponse.json({
          id: "rfnd_X",
          payment_id: "pay_someoneElse",
          amount: 1,
          receipt: null,
          status: "processed",
        }),
      ),
    );
    await expect(gw.fetchRefund(paymentId, "rfnd_X")).rejects.toEqual(
      new GatewayError("not_found"),
    );
  });

  it("logs no key, secret, signature or Basic header, even on failures", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    const gw = gatewayOf();
    const { gatewayOrderId } = await gw.createOrder({
      amountPaise: 45_000,
      receipt: "r",
      notes: {},
    });
    const { paymentId, signature } = msPay(state, gatewayOrderId, 45_000);
    gw.verifyPaymentSignature({ orderId: gatewayOrderId, paymentId, signature });
    gw.verifyWebhookSignature("{}", signature);
    server.use(
      http.get(`${RAZORPAY_BASE}/payments/:id`, () => new HttpResponse(null, { status: 503 })),
    );
    await gw.fetchPayment(paymentId).catch(() => {});
    await createRazorpay({ ...env, RAZORPAY_KEY_SECRET: hex(16) } as never)
      .fetchOrderPayments(gatewayOrderId)
      .catch(() => {});
    const logged = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    for (const secret of [keyId, keySecret, webhookSecret, signature, "Basic "]) {
      expect(logged).not.toContain(secret);
    }
  });

  it("maps 400 to rejected unless it says the id does not exist, which is not_found", async () => {
    const bad = (description: string) =>
      http.get(`${RAZORPAY_BASE}/payments/:id`, () =>
        HttpResponse.json({ error: { code: "BAD_REQUEST_ERROR", description } }, { status: 400 }),
      );
    server.use(bad("The id provided does not exist"));
    await expect(gatewayOf().fetchPayment("pay_1")).rejects.toEqual(new GatewayError("not_found"));
    server.use(bad("The amount is invalid"));
    await expect(gatewayOf().fetchPayment("pay_1")).rejects.toEqual(new GatewayError("rejected"));
    server.use(
      http.get(`${RAZORPAY_BASE}/payments/:id`, () => HttpResponse.json({}, { status: 400 })),
    );
    await expect(gatewayOf().fetchPayment("pay_1")).rejects.toEqual(new GatewayError("rejected"));
    server.use(
      http.get(`${RAZORPAY_BASE}/payments/:id`, () => new HttpResponse(null, { status: 404 })),
    );
    await expect(gatewayOf().fetchPayment("pay_1")).rejects.toEqual(new GatewayError("not_found"));
  });

  it("fails closed on a payment that is not INR or has no amount_refunded", async () => {
    const payment = {
      id: "pay_1",
      order_id: "order_1",
      amount: 5000,
      amount_refunded: 0,
      currency: "INR",
      status: "captured",
    };
    const answer = (body: object) =>
      server.use(http.get(`${RAZORPAY_BASE}/payments/:id`, () => HttpResponse.json(body)));
    answer(payment);
    expect(await gatewayOf().fetchPayment("pay_1")).toMatchObject({ amountRefundedPaise: 0 });
    answer({ ...payment, currency: "USD" });
    await expect(gatewayOf().fetchPayment("pay_1")).rejects.toEqual(
      new GatewayError("unavailable"),
    );
    const without: Partial<typeof payment> = { ...payment };
    delete without.amount_refunded;
    answer(without);
    await expect(gatewayOf().fetchPayment("pay_1")).rejects.toEqual(
      new GatewayError("unavailable"),
    );
  });

  it("asks for up to 100 refunds, so a retry beyond the first 10 is still found", async () => {
    const urls: string[] = [];
    server.use(
      http.get(`${RAZORPAY_BASE}/payments/:id/refunds`, ({ request }) => {
        urls.push(new URL(request.url).search);
        const items = Array.from({ length: 12 }, (_, i) => ({
          id: `rfnd_${i}`,
          payment_id: "pay_1",
          receipt: i === 11 ? "rf_AAR-2611-00001" : `other_${i}`,
          status: "processed",
        }));
        return HttpResponse.json({ items });
      }),
    );
    const refund = await gatewayOf().refund({
      paymentId: "pay_1",
      amountPaise: 100,
      receipt: "rf_AAR-2611-00001",
    });
    expect(refund.refundId).toBe("rfnd_11");
    expect(urls).toEqual(["?count=100"]);
  });
});
