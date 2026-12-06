import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayHandoff } from "@/server/orders/place";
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

/** happy-dom never fetches scripts; this says whether an injected one "loads" or fails. */
const scriptsLoad = (ok: boolean) => {
  (
    window as unknown as { happyDOM: { settings: { handleDisabledFileLoadingAsSuccess: boolean } } }
  ).happyDOM.settings.handleDisabledFileLoadingAsSuccess = ok;
};

beforeEach(() => {
  scriptsLoad(true);
  resetPayOnlineForTests(go);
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

describe("payOnline", () => {
  it('with the "fake" key sends the browser to the dev pay page, and loads no script', () => {
    void payOnline(handoff("fake"), ORDER);
    expect(go).toHaveBeenCalledWith(`/dev/pay/order_abc?number=${NUMBER}`);
    expect(document.querySelector("script")).toBeNull();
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

  it("a payment the server does not accept is failed, and still lands on the order page", async () => {
    verify.mockResolvedValue({ ok: false, error: "payment_not_captured" });
    const done = payOnline(handoff("rzp_test_x"), ORDER);
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    opened[0]!.handler({
      razorpay_order_id: "order_abc",
      razorpay_payment_id: "pay_1",
      razorpay_signature: "a".repeat(64),
    });
    await expect(done).resolves.toBe("failed");
    expect(go).toHaveBeenCalledWith(`/order/${NUMBER}`);
  });

  it("closing the window is dismissed and goes to the order page, where Pay now retries", async () => {
    const done = payOnline(handoff("rzp_test_x"), ORDER);
    await vi.waitFor(() => expect(opened).toHaveLength(1));
    opened[0]!.modal.ondismiss();
    await expect(done).resolves.toBe("dismissed");
    expect(go).toHaveBeenCalledWith(`/order/${NUMBER}`);
    expect(verify).not.toHaveBeenCalled();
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
