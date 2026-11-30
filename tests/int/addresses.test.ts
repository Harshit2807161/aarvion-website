import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/account/addresses/route";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import "@/server/db/register-all";
import { resetDepsForTests } from "@/server/deps";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { getReq, jsonPost } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { signedIn } from "../helpers/session";

const SECRET_LINE = "Flat 404 Zebra Residency";
let clock: ReturnType<typeof installClock>;
let logs: ReturnType<typeof vi.spyOn>[] = [];

const addr = (n: number, makeDefault = false) => ({
  name: "Asha Rao",
  mobile: "9876543210",
  line1: n === 0 ? SECRET_LINE : `House ${n} Rose Lane`,
  line2: "Shahdara",
  pincode: "110092",
  city: "New Delhi",
  state: "Delhi",
  makeDefault,
});
const post = (body: unknown, cookie?: string, opts = {}) =>
  POST(jsonPost("/api/account/addresses", body, { cookie, ...opts }));
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reads arbitrary response JSON
const json = async (res: Response) => (await res.json()) as Record<string, any>;

beforeAll(async () => {
  await startMemoryReplSet();
}, 120_000);
afterAll(async () => {
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  clock = installClock("2026-11-28T10:00:00Z");
  logs = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );
  await clearCollections(USERS_COLLECTION, SESSIONS_COLLECTION, RATE_LIMITS_COLLECTION);
});

describe("POST and GET /api/account/addresses", () => {
  it("makes the first address the default, even with makeDefault false", async () => {
    const { cookie } = await signedIn();
    clock.advance(2 * 60_000); // past the 60 s touch interval, so the session slides
    const res = await post(addr(1), cookie);
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("set-cookie")).toContain("aarv_sid");
    const body = await json(res);
    expect(body.address).toMatchObject({ isDefault: true, line1: "House 1 Rose Lane" });
    expect(body.address.id).toMatch(/^[0-9a-f]{24}$/);
    expect(body.address).not.toHaveProperty("createdAt");
    expect(body.addresses).toHaveLength(1);
  });

  it("keeps the default unless makeDefault is true, then moves it", async () => {
    const { cookie } = await signedIn();
    const first = (await json(await post(addr(1), cookie))).address;
    const second = (await json(await post(addr(2, false), cookie))).address;
    expect(second.isDefault).toBe(false);
    let list = (await json(await GET(getReq("/api/account/addresses", { cookie })))).addresses;
    expect(list.map((a: { id: string }) => a.id)).toEqual([first.id, second.id]);
    const third = (await json(await post(addr(3, true), cookie))).address;
    expect(third.isDefault).toBe(true);
    list = (await json(await GET(getReq("/api/account/addresses", { cookie })))).addresses;
    expect(list.filter((a: { isDefault: boolean }) => a.isDefault)).toHaveLength(1);
    expect(list[0].id).toBe(third.id);
    expect(list.map((a: { id: string }) => a.id)).toEqual([third.id, second.id, first.id]);
  });

  it("refuses an 11th address with 409 address_limit", async () => {
    const { cookie } = await signedIn();
    for (let i = 1; i <= 10; i++) expect((await post(addr(i), cookie)).status).toBe(201);
    const res = await post(addr(11), cookie);
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: "address_limit" });
    const list = (await json(await GET(getReq("/api/account/addresses", { cookie })))).addresses;
    expect(list).toHaveLength(10);
  });

  it("a retry after a lost 201 stores one address: the same fields come back with 200", async () => {
    const { cookie } = await signedIn();
    const first = await post(addr(1), cookie);
    expect(first.status).toBe(201);
    const created = (await json(first)).address;
    const retry = await post(addr(1), cookie);
    expect(retry.status).toBe(200);
    const body = await json(retry);
    expect(body.address.id).toBe(created.id);
    expect(body.addresses).toHaveLength(1);
    // A different address is still added.
    expect((await post(addr(2), cookie)).status).toBe(201);
  });

  it("a retry spends nothing from a full book, and a differing landmark is a different address", async () => {
    const { cookie } = await signedIn();
    for (let i = 1; i <= 10; i++) await post(addr(i), cookie);
    const retry = await post(addr(10), cookie);
    expect(retry.status).toBe(200);
    expect((await json(retry)).addresses).toHaveLength(10);
    expect((await post({ ...addr(10), landmark: "Near the temple" }, cookie)).status).toBe(409);
  });

  it("an identical post with makeDefault moves the default to the stored address", async () => {
    const { cookie } = await signedIn();
    const first = (await json(await post(addr(1), cookie))).address;
    await post(addr(2, true), cookie);
    const again = await post(addr(1, true), cookie);
    expect(again.status).toBe(200);
    const body = await json(again);
    expect(body.address).toMatchObject({ id: first.id, isDefault: true });
    expect(body.addresses.filter((a: { isDefault: boolean }) => a.isDefault)).toHaveLength(1);
    expect(body.addresses).toHaveLength(2);
  });

  it("two parallel identical posts store one address", async () => {
    const { cookie } = await signedIn();
    const results = await Promise.all([post(addr(1), cookie), post(addr(1), cookie)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 201]);
    const list = (await json(await GET(getReq("/api/account/addresses", { cookie })))).addresses;
    expect(list).toHaveLength(1);
  });

  it("stores exactly 10 of 11 parallel posts on an empty book, with one default", async () => {
    const { cookie, user } = await signedIn();
    const results = await Promise.all(
      Array.from({ length: 11 }, (_, i) => post(addr(i + 1, i % 2 === 0), cookie)),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(10);
    expect(results.filter((r) => r.status === 409)).toHaveLength(1);
    const doc = await (await getDb()).collection(USERS_COLLECTION).findOne({ _id: user._id });
    const stored = doc!.addresses as { isDefault: boolean }[];
    expect(stored).toHaveLength(10);
    expect(stored.filter((a) => a.isDefault)).toHaveLength(1);
  });

  it("stores text starting with $ literally", async () => {
    const { cookie } = await signedIn();
    const res = await post({ ...addr(1), line1: "$addresses" }, cookie);
    expect((await json(res)).address.line1).toBe("$addresses");
  });

  it("keeps each user's book separate", async () => {
    const a = await signedIn();
    const b = await signedIn();
    await post(addr(1), a.cookie);
    const list = (await json(await GET(getReq("/api/account/addresses", { cookie: b.cookie }))))
      .addresses;
    expect(list).toEqual([]);
  });

  it("answers 403 without an Origin, 401 without a cookie, 400 for a bad body", async () => {
    const { cookie } = await signedIn();
    expect((await post(addr(1), cookie, { origin: null })).status).toBe(403);
    expect((await post(addr(1))).status).toBe(401);
    expect((await GET(getReq("/api/account/addresses"))).status).toBe(401);
    expect((await post({ ...addr(1), mobile: "123" }, cookie)).status).toBe(400);
    expect((await post({ ...addr(1), extra: 1 }, cookie)).status).toBe(400);
  });

  it("re-issues the sliding cookie on a 400, a 415 and a 429 too", async () => {
    const { cookie } = await signedIn();
    clock.advance(2 * 60_000);
    const bad = await post({ ...addr(1), mobile: "1" }, cookie);
    expect(bad.status).toBe(400);
    expect(bad.headers.get("set-cookie")).toContain("aarv_sid");
    clock.advance(2 * 60_000);
    const wrongType = await POST(
      jsonPost("/api/account/addresses", "x", { cookie, contentType: "text/plain" }),
    );
    expect(wrongType.status).toBe(415);
    expect(wrongType.headers.get("set-cookie")).toContain("aarv_sid");
    for (let i = 0; i < 58; i++) await post({ ...addr(1), mobile: "1" }, cookie);
    clock.advance(2 * 60_000);
    const limited = await post({ ...addr(1), mobile: "1" }, cookie);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
    expect(limited.headers.get("set-cookie")).toContain("aarv_sid");
  });

  it("leaves another user's book untouched by a POST", async () => {
    const a = await signedIn();
    const b = await signedIn();
    const mine = (await json(await post(addr(1), a.cookie))).address;
    await post(addr(2, true), b.cookie);
    const list = (await json(await GET(getReq("/api/account/addresses", { cookie: a.cookie }))))
      .addresses;
    expect(list).toEqual([mine]);
  });

  it("from 9 stored, 3 parallel makeDefault adds store 10 with one default", async () => {
    const { cookie, user } = await signedIn();
    for (let i = 1; i <= 9; i++) await post(addr(i), cookie);
    const results = await Promise.all([1, 2, 3].map((i) => post(addr(20 + i, true), cookie)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    const doc = await (await getDb()).collection(USERS_COLLECTION).findOne({ _id: user._id });
    const stored = doc!.addresses as { isDefault: boolean }[];
    expect(stored).toHaveLength(10);
    expect(stored.filter((a) => a.isDefault)).toHaveLength(1);
  });

  it("limits POST to 60 an hour per user, with Retry-After", async () => {
    const { cookie } = await signedIn();
    const bad = { ...addr(1), mobile: "1" };
    for (let i = 0; i < 60; i++) expect((await post(bad, cookie)).status).toBe(400);
    const res = await post(bad, cookie);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBeTruthy();
  });

  it("logs no address text", async () => {
    const { cookie } = await signedIn();
    await post(addr(0), cookie);
    await post({ ...addr(0), mobile: "1" }, cookie);
    await GET(getReq("/api/account/addresses", { cookie }));
    const logged = JSON.stringify(logs.flatMap((s) => s.mock.calls));
    for (const text of [SECRET_LINE, "9876543210", "Shahdara", "Asha Rao"]) {
      expect(logged).not.toContain(text);
    }
  });
});
