import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addAddress, getCheckout, payOrder, placeOrder, verifyPayment } from "./checkout-api";

const cart = { lines: [], totals: { packs: 0, payablePaise: 0 }, removed: [] };
const reply = (status: number, body: unknown) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const PLACE = {
  idempotencyKey: "0b8f9c9e-4a5c-4f43-9c5b-2f0a6f7d1a11",
  cartRev: 3,
  expectedPayablePaise: 38700,
  expectedPacks: ["Strip of 14 tablets"],
  addressId: "a".repeat(24),
  rxId: null,
  method: "cod" as const,
};
const ADDRESS = {
  name: "Priya Sharma",
  mobile: "9876543210",
  line1: "12 Rose Apartments",
  line2: "MG Road",
  pincode: "560001",
  city: "Bengaluru",
  state: "Karnataka" as const,
  makeDefault: true,
};

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () => reply(200, {}));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("checkout api", () => {
  it("getCheckout returns the view on 200", async () => {
    const body = {
      cart,
      cartRev: 1,
      addresses: [],
      rx: { needed: true, saved: [], past: [] },
      payment: { onlineEnabled: false },
    };
    fetchMock.mockResolvedValue(reply(200, body));
    expect(await getCheckout()).toEqual({ ok: true, view: body });
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/checkout");
  });

  it("a 200 that is not a checkout view is a network failure", async () => {
    fetchMock.mockResolvedValue(reply(200, { hello: "world" }));
    expect(await getCheckout()).toEqual({ ok: false, error: "network" });
  });

  it("a checkout body missing cartRev or payment is a network failure, not a half-built view", async () => {
    const body = { cart, addresses: [], rx: { needed: true, saved: [], past: [] } };
    fetchMock.mockResolvedValue(reply(200, { ...body, payment: { onlineEnabled: false } }));
    expect(await getCheckout()).toEqual({ ok: false, error: "network" });
    fetchMock.mockResolvedValue(reply(200, { ...body, cartRev: 1 }));
    expect(await getCheckout()).toEqual({ ok: false, error: "network" });
  });

  it("a 409 price_changed carries the fresh cart", async () => {
    fetchMock.mockResolvedValue(reply(409, { error: "price_changed", cart, cartRev: 4 }));
    expect(await placeOrder(PLACE)).toEqual({
      ok: false,
      error: "price_changed",
      cart,
      cartRev: 4,
    });
  });

  it("a 409 earlier_order_paid carries the order number, and only a well-formed one", async () => {
    fetchMock.mockResolvedValue(
      reply(409, { error: "earlier_order_paid", orderNumber: "AAR-2026-00041" }),
    );
    expect(await placeOrder(PLACE)).toEqual({
      ok: false,
      error: "earlier_order_paid",
      orderNumber: "AAR-2026-00041",
    });
    fetchMock.mockResolvedValue(reply(409, { error: "earlier_order_paid", orderNumber: "../x" }));
    expect(await placeOrder(PLACE)).toEqual({ ok: false, error: "earlier_order_paid" });
  });

  it("posts the placement as JSON and reports a replay", async () => {
    const order = { number: "AAR-2611-00001" };
    fetchMock.mockResolvedValue(reply(200, { order, payment: null }));
    expect(await placeOrder(PLACE)).toEqual({ ok: true, order, payment: null, replay: true });
    fetchMock.mockResolvedValue(reply(201, { order, payment: null }));
    expect(await placeOrder(PLACE)).toMatchObject({ ok: true, replay: false });
    const [path, init] = fetchMock.mock.calls[0]!;
    expect(path).toBe("/api/orders");
    expect(init).toMatchObject({ method: "POST", credentials: "same-origin" });
    expect(JSON.parse(init.body)).toEqual(PLACE);
  });

  it("a 503 carries the retry delay", async () => {
    fetchMock.mockResolvedValue(reply(503, { error: "gateway_unavailable", retryAfterSec: 5 }));
    expect(await placeOrder(PLACE)).toEqual({
      ok: false,
      error: "gateway_unavailable",
      retryAfterSec: 5,
    });
  });

  it("maps 401 and 429", async () => {
    fetchMock.mockResolvedValue(reply(401, { error: "unauthenticated" }));
    expect(await getCheckout()).toEqual({ ok: false, error: "unauthenticated" });
    fetchMock.mockResolvedValue(reply(429, { error: "rate_limited", retryAfterSec: 90 }));
    expect(await addAddress(ADDRESS)).toEqual({
      ok: false,
      error: "rate_limited",
      retryAfterSec: 90,
    });
  });

  it("adds an address and verifies and pays by their routes", async () => {
    const address = { id: "a".repeat(24) };
    fetchMock.mockResolvedValue(reply(201, { address, addresses: [address] }));
    expect(await addAddress(ADDRESS)).toEqual({ ok: true, address, addresses: [address] });
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/account/addresses");

    fetchMock.mockResolvedValue(reply(200, { order: { number: "AAR-2611-00001" } }));
    const body = {
      number: "AAR-2611-00001",
      gatewayOrderId: "order_1",
      paymentId: "pay_1",
      signature: "f".repeat(64),
    };
    expect(await verifyPayment(body)).toMatchObject({ ok: true });
    expect(fetchMock.mock.calls[1]![0]).toBe("/api/payments/verify");

    const handoff = { gatewayOrderId: "order_1" };
    fetchMock.mockResolvedValue(reply(200, handoff));
    expect(await payOrder("AAR-2611-00001")).toEqual({ ok: true, payment: handoff });
    expect(fetchMock.mock.calls[2]![0]).toBe("/api/orders/AAR-2611-00001/pay");
  });

  it("a timeout, a transport failure, a non-JSON body and a 500 are all network", async () => {
    const abort = new DOMException("timed out", "TimeoutError");
    fetchMock.mockRejectedValue(abort);
    expect(await getCheckout()).toEqual({ ok: false, error: "network" });
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await placeOrder(PLACE)).toEqual({ ok: false, error: "network" });
    fetchMock.mockResolvedValue(reply(502, "<html>bad gateway</html>"));
    expect(await getCheckout()).toEqual({ ok: false, error: "network" });
    fetchMock.mockResolvedValue(reply(500, { error: "internal_error" }));
    expect(await getCheckout()).toEqual({ ok: false, error: "network" });
  });

  it("gives every request a 15 second timeout signal", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await getCheckout();
    expect(timeout).toHaveBeenCalledWith(15_000);
    expect(fetchMock.mock.calls[0]![1].signal).toBeInstanceOf(AbortSignal);
    timeout.mockRestore();
  });

  it("does not trust an error code that is not a plain token", async () => {
    fetchMock.mockResolvedValue(reply(409, { error: "<script>alert(1)</script>" }));
    expect(await placeOrder(PLACE)).toEqual({ ok: false, error: "network" });
  });
});
