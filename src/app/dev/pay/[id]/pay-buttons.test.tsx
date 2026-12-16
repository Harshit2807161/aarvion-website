import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyPayment } from "@/components/checkout/checkout-api";
import { PayButtons } from "./pay-buttons";

vi.mock("@/components/checkout/checkout-api", () => ({ verifyPayment: vi.fn() }));
const verify = vi.mocked(verifyPayment);
const NUMBER = "AAR-2612-00042";
const go = vi.fn();
const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify({ paymentId: "pay_fake_1", signature: "b".repeat(64) }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
  verify.mockResolvedValue({ ok: true, order: {} as never });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const sent = () => JSON.parse(fetchMock.mock.calls[0]![1].body as string);

describe("PayButtons (dev pay page)", () => {
  it("renders both buttons disabled on the server (before React attaches the handlers)", async () => {
    const { renderToString } = await import("react-dom/server");
    const html = renderToString(<PayButtons gatewayOrderId="order_fake_1" number={NUMBER} />);
    expect(html.match(/<button[^>]*disabled=""/g)).toHaveLength(2);
  });

  it("enables them once mounted", () => {
    render(<PayButtons gatewayOrderId="order_fake_1" number={NUMBER} go={go} />);
    expect(screen.getByRole("button", { name: "Pay" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Fail" })).toBeEnabled();
  });

  it("Pay captures the fake payment, verifies it as Checkout.js would, then opens the order", async () => {
    render(<PayButtons gatewayOrderId="order_fake_1" number={NUMBER} go={go} />);
    await userEvent.click(screen.getByRole("button", { name: "Pay" }));
    expect(fetchMock.mock.calls[0]![0]).toBe("/dev/pay");
    expect(sent()).toEqual({ gatewayOrderId: "order_fake_1", outcome: "captured" });
    expect(verify).toHaveBeenCalledWith({
      number: NUMBER,
      gatewayOrderId: "order_fake_1",
      paymentId: "pay_fake_1",
      signature: "b".repeat(64),
    });
    expect(go).toHaveBeenCalledWith(`/order/${NUMBER}`);
  });

  it("Fail records a failed payment and opens the order without verifying (Razorpay calls no handler)", async () => {
    render(<PayButtons gatewayOrderId="order_fake_1" number={NUMBER} go={go} />);
    await userEvent.click(screen.getByRole("button", { name: "Fail" }));
    expect(sent()).toEqual({ gatewayOrderId: "order_fake_1", outcome: "failed" });
    expect(verify).not.toHaveBeenCalled();
    expect(go).toHaveBeenCalledWith(`/order/${NUMBER}`);
  });

  it("says so when the dev route refuses, and stays", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 404 }));
    render(<PayButtons gatewayOrderId="order_fake_1" number={NUMBER} go={go} />);
    await userEvent.click(screen.getByRole("button", { name: "Pay" }));
    expect(await screen.findByText(/The test payment failed \(404\)/)).toBeInTheDocument();
    expect(go).not.toHaveBeenCalled();
  });
});
