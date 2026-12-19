import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayHandoff } from "@/server/orders/place";
import { isConfirming, wasTried } from "@/components/orders/pay-attempt";
import { verifyPayment } from "./checkout-api";
import { CHECKOUT_JS, payOnline, resetPayOnlineForTests } from "./pay-online";

vi.mock("./checkout-api", () => ({ verifyPayment: vi.fn() }));
const verify = vi.mocked(verifyPayment);

const NUMBER = "AAR-2612-00042";
const ORDER = { number: NUMBER };
const handoff = (keyId: string): GatewayHandoff => ({
  gatewayOrderId: "order_abc",
  amountPaise: 477400,
  keyId,
  number: NUMBER,
});

type Opts = {
  key: string;
  order_id: string;
  amount: number;
  currency: string;
  name: string;
  handler(r: Record<string, string>): void;
  modal: { ondismiss(): void };
};
let opened: Opts[] = [];
const go = vi.fn();
const wait = vi.fn<(ms: number) => Promise<void>>(() => Promise.resolve());

/** happy-dom never fetches scripts; this says whether an injected one "loads" or fails. */
const scriptsLoad = (ok: boolean) => {
  (
    window as unknown as { happyDOM: { settings: { handleDisabledFileLoadingAsSuccess: boolean } } }
  ).happyDOM.settings.handleDisabledFileLoadingAsSuccess = ok;
};

beforeEach(() => {
  scriptsLoad(true);
  sessionStorage.clear();
  resetPayOnlineForTests(go, wait);
  opened = [];
  vi.stubGlobal(
    "Razorpay",
    class {
      constructor(o: Opts) {
        opened.push(o);
      }
      open() {}
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  document.head.innerHTML = "";
});

/** Opens Checkout.js for the order and reports Razorpay's success callback. */
async function paidByRazorpay() {
  const done = payOnline(handoff("rzp_test_x"), ORDER);
  await vi.waitFor(() => expect(opened).toHaveLength(1));
  opened[0]!.handler({
    razorpay_order_id: "order_abc",
    razorpay_payment_id: "pay_1",
    razorpay_signature: "a".repeat(64),
  });
  return done;
}

describe("payOnline", () => {
  it('with the "fake" key sends the browser to the dev pay page, and loads no script', () => {
    void payOnline(handoff("fake"), ORDER);
    expect(go).toHaveBeenCalledWith(`/dev/pay/order_abc?number=${NUMBER}`);
    expect(document.querySelector("script")).toBeNull();
    expect(wasTried(NUMBER)).toBe(true); // the order page can name a failure on return
  });

  it("with a real key injects Checkout.js once, even when called twice", async () => {
    void payOnline(handoff("rzp_test_x"), ORDER);
    void payOnline(handoff("rzp_test_x"), ORDER);
    expect(document.querySelectorAll(`script[src="${CHECKOUT_JS}"]`)).toHaveLength(1);
    expect(CHECKOUT_JS).toBe("https://checkout.razorpay.com/v1/checkout.js");
    await vi.waitFor(() => expect(opened).toHaveLength(2));
    expect(opened[0]).toMatchObject({
      key: "rzp_test_x",
      order_id: "order_abc",
      amount: 477400,
      currency: "INR",
      name: "Aarvion Pharmaceuticals",
    });
  });

  it("on success verifies the payment, then goes to the order page", async () => {
    verify.mockResolvedValue({ ok: true, order: {} as never });
    const done = payOnline(handoff("rzp_test_x"), ORDER);
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    opened[0]!.handler({
      razorpay_order_id: "order_abc",
      razorpay_payment_id: "pay_1",
      razorpay_signature: "a".repeat(64),
    });
    await expect(done).resolves.toBe("paid");
    expect(verify).toHaveBeenCalledWith({
      number: NUMBER,
      gatewayOrderId: "order_abc",
      paymentId: "pay_1",
      signature: "a".repeat(64),
    });
    expect(go).toHaveBeenCalledWith(`/order/${NUMBER}`);
  });

  it.each([
    "payment_not_captured",
    "payment_mismatch",
    "bad_signature",
    "online_payments_disabled",
    "not_found",
  ])(
    "after Razorpay's success, a %s refusal is unconfirmed (never failed), is not retried, and lands on the order page",
    async (error) => {
      verify.mockResolvedValue({ ok: false, error });
      await expect(paidByRazorpay()).resolves.toBe("unconfirmed");
      expect(verify).toHaveBeenCalledTimes(1);
      expect(wait).not.toHaveBeenCalled();
      expect(go).toHaveBeenCalledWith(`/order/${NUMBER}`);
      // The order page reads this: "confirming your payment", never "Pay now".
      expect(isConfirming(NUMBER)).toBe(true);
    },
  );

  it("a paid or dismissed payment leaves no confirming note", async () => {
    verify.mockResolvedValue({ ok: true, order: {} as never });
    await paidByRazorpay();
    expect(isConfirming(NUMBER)).toBe(false);
    opened = [];
    const dismissed = payOnline(handoff("rzp_test_x"), ORDER);
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    opened[0]!.modal.ondismiss();
    await expect(dismissed).resolves.toBe("dismissed");
    expect(isConfirming(NUMBER)).toBe(false);
  });

  describe("a verify that cannot confirm after Razorpay's success (money probably taken)", () => {
    it("503 gateway_unavailable waits its retryAfterSec, retries once, and is paid if that works", async () => {
      verify
        .mockResolvedValueOnce({ ok: false, error: "gateway_unavailable", retryAfterSec: 5 })
        .mockResolvedValueOnce({ ok: true, order: {} as never });
      await expect(paidByRazorpay()).resolves.toBe("paid");
      expect(wait).toHaveBeenCalledWith(5000);
      expect(verify).toHaveBeenCalledTimes(2);
      expect(verify.mock.calls[1]).toEqual(verify.mock.calls[0]);
      expect(go).toHaveBeenCalledTimes(1);
      expect(go).toHaveBeenCalledWith(`/order/${NUMBER}`);
    });

    it("503 twice is unconfirmed, not failed, and lands on the order page", async () => {
      verify.mockResolvedValue({ ok: false, error: "gateway_unavailable", retryAfterSec: 5 });
      await expect(paidByRazorpay()).resolves.toBe("unconfirmed");
      expect(verify).toHaveBeenCalledTimes(2);
      expect(go).toHaveBeenCalledWith(`/order/${NUMBER}`);
    });

    it("429 rate_limited caps a long Retry-After at 5 s, then is unconfirmed", async () => {
      verify.mockResolvedValue({ ok: false, error: "rate_limited", retryAfterSec: 3600 });
      await expect(paidByRazorpay()).resolves.toBe("unconfirmed");
      expect(wait).toHaveBeenCalledWith(5000);
      expect(verify).toHaveBeenCalledTimes(2);
    });

    it("a network error waits 2 s, retries once, then is unconfirmed", async () => {
      verify.mockResolvedValue({ ok: false, error: "network" });
      await expect(paidByRazorpay()).resolves.toBe("unconfirmed");
      expect(wait).toHaveBeenCalledWith(2000);
      expect(verify).toHaveBeenCalledTimes(2);
      expect(go).toHaveBeenCalledWith(`/order/${NUMBER}`);
    });

    it("a network error then a refusal is unconfirmed, with no second retry", async () => {
      verify
        .mockResolvedValueOnce({ ok: false, error: "network" })
        .mockResolvedValueOnce({ ok: false, error: "payment_mismatch" });
      await expect(paidByRazorpay()).resolves.toBe("unconfirmed");
      expect(verify).toHaveBeenCalledTimes(2);
    });

    it("a signed-out verify is unconfirmed without a retry (a retry cannot sign in)", async () => {
      verify.mockResolvedValue({ ok: false, error: "unauthenticated" });
      await expect(paidByRazorpay()).resolves.toBe("unconfirmed");
      expect(verify).toHaveBeenCalledTimes(1);
      expect(wait).not.toHaveBeenCalled();
      expect(go).toHaveBeenCalledWith(`/order/${NUMBER}`);
    });
  });

  it("closing the window is dismissed and goes to the order page, where Pay now retries", async () => {
    const done = payOnline(handoff("rzp_test_x"), ORDER);
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    opened[0]!.modal.ondismiss();
    await expect(done).resolves.toBe("dismissed");
    expect(go).toHaveBeenCalledWith(`/order/${NUMBER}`);
    expect(verify).not.toHaveBeenCalled();
    expect(wasTried(NUMBER)).toBe(true);
  });

  it("a script that cannot load is failed, goes to the order page, and is tried again next time", async () => {
    scriptsLoad(false);
    const done = payOnline(handoff("rzp_test_x"), ORDER);
    await expect(done).resolves.toBe("failed");
    expect(go).toHaveBeenCalledWith(`/order/${NUMBER}`);
    expect(document.querySelector("script")).toBeNull();
    scriptsLoad(true);
    void payOnline(handoff("rzp_test_x"), ORDER);
    expect(document.querySelectorAll(`script[src="${CHECKOUT_JS}"]`)).toHaveLength(1);
  });
});
