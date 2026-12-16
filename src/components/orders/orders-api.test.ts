import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cancelOrder, getOrder, listOrders, payOrder, reorder } from "./orders-api";

const NUMBER = "AAR-2612-00042";
const reply = (status: number, body: unknown) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const cart = { lines: [], totals: { packs: 0, payablePaise: 0 }, removed: [] };

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () => reply(200, {}));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("orders api", () => {
  it("getOrder returns the order on 200 and asks for the right URL", async () => {
    fetchMock.mockResolvedValue(reply(200, { order: { number: NUMBER, status: "placed" } }));
    const r = await getOrder(NUMBER);
    expect(r).toMatchObject({ ok: true, order: { number: NUMBER } });
    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/orders/${NUMBER}`);
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({
      method: "GET",
      credentials: "same-origin",
    });
  });

  it("a 404 is not_found, and nothing throws", async () => {
    fetchMock.mockResolvedValue(reply(404, { error: "not_found" }));
    expect(await getOrder(NUMBER)).toEqual({ ok: false, error: "not_found" });
  });

  it("a 401 is unauthenticated", async () => {
    fetchMock.mockResolvedValue(reply(401, { error: "unauthenticated" }));
    expect(await getOrder(NUMBER)).toEqual({ ok: false, error: "unauthenticated" });
  });

  it("a thrown fetch, a non-JSON body and a 200 without an order are network", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    expect(await getOrder(NUMBER)).toEqual({ ok: false, error: "network" });
    fetchMock.mockResolvedValueOnce(reply(200, "<html>"));
    expect(await getOrder(NUMBER)).toEqual({ ok: false, error: "network" });
    fetchMock.mockResolvedValueOnce(reply(200, { order: {} }));
    expect(await getOrder(NUMBER)).toEqual({ ok: false, error: "network" });
    fetchMock.mockResolvedValueOnce(reply(500, { error: "boom" }));
    expect(await getOrder(NUMBER)).toEqual({ ok: false, error: "network" });
  });

  it("cancelOrder posts the reason and note, and keeps not_cancellable", async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { order: { number: NUMBER, status: "cancelled" } }));
    const ok = await cancelOrder(NUMBER, { reason: "prescription_changed", note: "new doctor" });
    expect(ok).toMatchObject({ ok: true, order: { status: "cancelled" } });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`/api/orders/${NUMBER}/cancel`);
    expect(JSON.parse(init.body)).toEqual({ reason: "prescription_changed", note: "new doctor" });
    fetchMock.mockResolvedValueOnce(reply(409, { error: "not_cancellable" }));
    expect(await cancelOrder(NUMBER, { reason: "other" })).toEqual({
      ok: false,
      error: "not_cancellable",
    });
  });

  it("reorder returns the cart and whether it was trimmed", async () => {
    fetchMock.mockResolvedValue(reply(200, { ...cart, trimmed: true }));
    const r = await reorder(NUMBER);
    expect(r).toMatchObject({ ok: true, trimmed: true, cart: { removed: [] } });
    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/orders/${NUMBER}/reorder`);
    fetchMock.mockResolvedValue(reply(200, { nope: true }));
    expect(await reorder(NUMBER)).toEqual({ ok: false, error: "network" });
  });

  it("payOrder returns the handoff and keeps not_payable", async () => {
    const handoff = { gatewayOrderId: "order_1", amountPaise: 100, keyId: "k", number: NUMBER };
    fetchMock.mockResolvedValueOnce(reply(200, handoff));
    expect(await payOrder(NUMBER)).toEqual({ ok: true, payment: handoff });
    fetchMock.mockResolvedValueOnce(reply(409, { error: "not_payable" }));
    expect(await payOrder(NUMBER)).toEqual({ ok: false, error: "not_payable" });
  });

  it("listOrders returns the summaries", async () => {
    fetchMock.mockResolvedValue(reply(200, { orders: [{ number: NUMBER }] }));
    expect(await listOrders()).toEqual({ ok: true, orders: [{ number: NUMBER }], more: false });
    fetchMock.mockResolvedValue(reply(200, { orders: [{ number: NUMBER }], more: true }));
    expect(await listOrders()).toEqual({ ok: true, orders: [{ number: NUMBER }], more: true });
  });
});
