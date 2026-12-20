import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addressView } from "../../../tests/helpers/address";
import {
  addAddress,
  deleteAddress,
  listAddresses,
  setDefaultAddress,
  updateAddress,
} from "./account-api";

const reply = (status: number, body: unknown) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const A = addressView({ id: "aaaaaaaaaaaaaaaaaaaaaaaa" });
const B = addressView({
  id: "bbbbbbbbbbbbbbbbbbbbbbbb",
  isDefault: false,
  landmark: "Near the park",
});
const INPUT = {
  name: "Priya Sharma",
  mobile: "9876543210",
  line1: "Flat 302",
  line2: "Sector 9",
  pincode: "110075",
  city: "New Delhi",
  state: "Delhi",
  makeDefault: false,
} as const;

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () => reply(200, { addresses: [A, B] }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());
const sent = () => fetchMock.mock.calls[0]! as [string, RequestInit];

describe("account api: listAddresses", () => {
  it("GETs the book uncached and returns it in the server's order", async () => {
    expect(await listAddresses()).toEqual({ ok: true, addresses: [A, B] });
    const [url, init] = sent();
    expect(url).toBe("/api/account/addresses");
    expect(init).toMatchObject({ method: "GET", cache: "no-store", credentials: "same-origin" });
  });

  it("an empty book is a success", async () => {
    fetchMock.mockResolvedValue(reply(200, { addresses: [] }));
    expect(await listAddresses()).toEqual({ ok: true, addresses: [] });
  });

  it("a 200 without a well-formed book is network, and a 401 is unauthenticated", async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { addresses: [{ id: 1 }] }));
    expect(await listAddresses()).toEqual({ ok: false, error: "network" });
    fetchMock.mockResolvedValueOnce(reply(200, { nothing: true }));
    expect(await listAddresses()).toEqual({ ok: false, error: "network" });
    fetchMock.mockResolvedValueOnce(reply(401, { error: "unauthenticated" }));
    expect(await listAddresses()).toEqual({ ok: false, error: "unauthenticated" });
  });

  it("an already-aborted signal makes no request", async () => {
    const ctl = new AbortController();
    ctl.abort();
    expect(await listAddresses(ctl.signal)).toEqual({ ok: false, error: "network" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("account api: addAddress", () => {
  it("POSTs the input as JSON; 201 is the new address and the book", async () => {
    fetchMock.mockResolvedValue(reply(201, { address: B, addresses: [A, B] }));
    expect(await addAddress(INPUT)).toEqual({ ok: true, address: B, addresses: [A, B] });
    const [url, init] = sent();
    expect(url).toBe("/api/account/addresses");
    expect(init).toMatchObject({ method: "POST", credentials: "same-origin" });
    expect(init.headers).toMatchObject({ "Content-Type": "application/json" });
    expect(JSON.parse(init.body as string)).toEqual(INPUT);
  });

  it("200 (the same address was already stored) is a success too", async () => {
    fetchMock.mockResolvedValue(reply(200, { address: A, addresses: [A] }));
    expect(await addAddress(INPUT)).toEqual({ ok: true, address: A, addresses: [A] });
  });

  it("names address_limit (409) and invalid_request (400); other codes are network", async () => {
    fetchMock.mockResolvedValueOnce(reply(409, { error: "address_limit" }));
    expect(await addAddress(INPUT)).toEqual({ ok: false, error: "address_limit" });
    fetchMock.mockResolvedValueOnce(reply(400, { error: "invalid_request" }));
    expect(await addAddress(INPUT)).toEqual({ ok: false, error: "invalid_request" });
    fetchMock.mockResolvedValueOnce(reply(403, { error: "forbidden" }));
    expect(await addAddress(INPUT)).toEqual({ ok: false, error: "network" });
    fetchMock.mockResolvedValueOnce(reply(429, { error: "rate_limited", retryAfterSec: 120 }));
    expect(await addAddress(INPUT)).toEqual({
      ok: false,
      error: "rate_limited",
      retryAfterSec: 120,
    });
  });
});

describe("account api: updateAddress", () => {
  it("PUTs the input to the address's URL and returns the address and the book", async () => {
    fetchMock.mockResolvedValue(reply(200, { address: A, addresses: [A, B] }));
    expect(await updateAddress(A.id, INPUT)).toEqual({ ok: true, address: A, addresses: [A, B] });
    const [url, init] = sent();
    expect(url).toBe(`/api/account/addresses/${A.id}`);
    expect(init).toMatchObject({ method: "PUT" });
    expect(JSON.parse(init.body as string)).toEqual(INPUT);
  });

  it("names not_found (404) and invalid_request (400)", async () => {
    fetchMock.mockResolvedValueOnce(reply(404, { error: "not_found" }));
    expect(await updateAddress(A.id, INPUT)).toEqual({ ok: false, error: "not_found" });
    fetchMock.mockResolvedValueOnce(reply(400, { error: "invalid_request" }));
    expect(await updateAddress(A.id, INPUT)).toEqual({ ok: false, error: "invalid_request" });
  });
});

describe("account api: deleteAddress and setDefaultAddress", () => {
  it("DELETE returns the book that is left", async () => {
    fetchMock.mockResolvedValue(reply(200, { addresses: [A] }));
    expect(await deleteAddress(B.id)).toEqual({ ok: true, addresses: [A] });
    const [url, init] = sent();
    expect(url).toBe(`/api/account/addresses/${B.id}`);
    expect(init).toMatchObject({ method: "DELETE" });
  });

  it("POST .../default sends no body and returns the book", async () => {
    expect(await setDefaultAddress(B.id)).toEqual({ ok: true, addresses: [A, B] });
    const [url, init] = sent();
    expect(url).toBe(`/api/account/addresses/${B.id}/default`);
    expect(init).toMatchObject({ method: "POST" });
    expect(init.body).toBeUndefined();
  });

  it("both name not_found (404), and a 401 is unauthenticated", async () => {
    fetchMock.mockResolvedValueOnce(reply(404, { error: "not_found" }));
    expect(await deleteAddress(B.id)).toEqual({ ok: false, error: "not_found" });
    fetchMock.mockResolvedValueOnce(reply(404, { error: "not_found" }));
    expect(await setDefaultAddress(B.id)).toEqual({ ok: false, error: "not_found" });
    fetchMock.mockResolvedValueOnce(reply(401, {}));
    expect(await setDefaultAddress(B.id)).toEqual({ ok: false, error: "unauthenticated" });
  });

  it("a thrown fetch is network, and an id is escaped in the path", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    expect(await deleteAddress(B.id)).toEqual({ ok: false, error: "network" });
    fetchMock.mockResolvedValueOnce(reply(404, { error: "not_found" }));
    await deleteAddress("../x");
    expect(fetchMock.mock.calls[1]![0]).toBe("/api/account/addresses/..%2Fx");
  });
});
