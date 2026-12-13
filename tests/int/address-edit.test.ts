import { Collection, ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as SET_DEFAULT } from "@/app/api/account/addresses/[id]/default/route";
import { DELETE, PUT } from "@/app/api/account/addresses/[id]/route";
import {
  addAddress,
  deleteAddress,
  setDefaultAddress,
  updateAddress,
  type AddressInput,
} from "@/server/account/addresses";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import "@/server/db/register-all";
import { resetDepsForTests } from "@/server/deps";
import { ORDERS_COLLECTION } from "@/server/orders/orders";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { jsonReq, type JsonPostOpts } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder } from "../helpers/orders";
import { signedIn } from "../helpers/session";

const SECRET_LINE = "Flat 404 Zebra Residency";
let clock: ReturnType<typeof installClock>;
let logs: ReturnType<typeof vi.spyOn>[] = [];

const addr = (n: number, makeDefault = false): AddressInput => ({
  name: "Asha Rao",
  mobile: "9876543210",
  line1: n === 0 ? SECRET_LINE : `House ${n} Rose Lane`,
  line2: "Shahdara",
  pincode: "110092",
  city: "New Delhi",
  state: "Delhi",
  makeDefault,
});
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const put = (id: string, body: unknown, cookie?: string, opts: JsonPostOpts = {}) =>
  PUT(jsonReq("PUT", `/api/account/addresses/${id}`, body, { cookie, ...opts }), ctx(id));
const del = (id: string, cookie?: string, opts: JsonPostOpts = {}) =>
  DELETE(
    jsonReq("DELETE", `/api/account/addresses/${id}`, undefined, { cookie, ...opts }),
    ctx(id),
  );
const setDefault = (id: string, cookie?: string, opts: JsonPostOpts = {}) =>
  SET_DEFAULT(
    jsonReq("POST", `/api/account/addresses/${id}/default`, undefined, { cookie, ...opts }),
    ctx(id),
  );
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reads arbitrary response JSON
const json = async (res: Response) => (await res.json()) as Record<string, any>;
type Stored = { id: string; isDefault: boolean; createdAt: Date; line1: string };
const rawUser = async (id: ObjectId) =>
  (await getDb()).collection(USERS_COLLECTION).findOne({ _id: id });
const stored = async (id: ObjectId) => ((await rawUser(id))?.addresses ?? []) as Stored[];
const defaults = (list: { isDefault: boolean }[]) => list.filter((a) => a.isDefault);
const defaultIds = (list: { id: string; isDefault: boolean }[]) =>
  list.filter((a) => a.isDefault).map((a) => a.id);

/** Three addresses a minute apart: A (the default, oldest), B, C (newest). */
async function bookOfThree(userId: ObjectId) {
  const ids: string[] = [];
  for (const [i, makeDefault] of [
    [1, true],
    [2, false],
    [3, false],
  ] as const) {
    const res = await addAddress(userId, addr(i, makeDefault), clock.now());
    if (!res.ok) throw new Error("seed failed");
    ids.push(res.address.id);
    clock.advance(60_000);
  }
  const [a, b, c] = ids as [string, string, string];
  return { a, b, c };
}

beforeAll(async () => {
  await startMemoryReplSet();
}, 120_000);
afterAll(async () => {
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  clock = installClock("2026-12-06T10:00:00Z");
  logs = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );
  await clearCollections(
    USERS_COLLECTION,
    SESSIONS_COLLECTION,
    RATE_LIMITS_COLLECTION,
    ORDERS_COLLECTION,
    PRESCRIPTIONS_COLLECTION,
  );
});

describe("PUT /api/account/addresses/[id]", () => {
  it("edits the fields and keeps id, createdAt and isDefault", async () => {
    const { cookie, user } = await signedIn();
    const { a, b } = await bookOfThree(user._id);
    const before = await stored(user._id);
    const res = await put(a, { ...addr(9), landmark: "Near the park" }, cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await json(res);
    expect(body.address).toMatchObject({ id: a, isDefault: true, line1: "House 9 Rose Lane" });
    expect(body.address.landmark).toBe("Near the park");
    expect(body.address).not.toHaveProperty("createdAt");
    expect(body.addresses).toHaveLength(3);
    const after = await stored(user._id);
    const was = before.find((x) => x.id === a)!;
    const now = after.find((x) => x.id === a)!;
    expect(now.createdAt).toEqual(was.createdAt);
    expect(after.find((x) => x.id === b)!.isDefault).toBe(false);
    // A later edit without a landmark drops it.
    const again = await json(await put(a, addr(9), cookie));
    expect(again.address).not.toHaveProperty("landmark");
  });

  it("makeDefault true on a non-default moves the default; false on the default keeps it", async () => {
    const { cookie, user } = await signedIn();
    const { a, b } = await bookOfThree(user._id);
    let body = await json(await put(b, addr(5, true), cookie));
    expect(body.address.isDefault).toBe(true);
    expect(defaultIds(body.addresses)).toEqual([b]);
    body = await json(await put(b, addr(6, false), cookie));
    expect(body.address.isDefault).toBe(true);
    expect(defaultIds(await stored(user._id))).toEqual([b]);
    body = await json(await put(a, addr(7, false), cookie));
    expect(body.address.isDefault).toBe(false);
  });

  it("stores text starting with $ literally", async () => {
    const { cookie, user } = await signedIn();
    const { a } = await bookOfThree(user._id);
    const body = await json(await put(a, { ...addr(1), line1: "$foo" }, cookie));
    expect(body.address.line1).toBe("$foo");
    expect((await stored(user._id)).find((x) => x.id === a)!.line1).toBe("$foo");
  });

  it("answers 400 for a bad body, 403 without an Origin, 401 signed out", async () => {
    const { cookie, user } = await signedIn();
    const { a } = await bookOfThree(user._id);
    expect((await put(a, { ...addr(1), mobile: "1" }, cookie)).status).toBe(400);
    expect((await put(a, { ...addr(1), extra: 1 }, cookie)).status).toBe(400);
    expect((await put(a, addr(1), cookie, { origin: null })).status).toBe(403);
    expect((await put(a, addr(1))).status).toBe(401);
  });
});

describe("DELETE /api/account/addresses/[id]", () => {
  it("deleting the default of three makes the newest remaining the default", async () => {
    const { cookie, user } = await signedIn();
    const { a, b, c } = await bookOfThree(user._id);
    const res = await del(a, cookie);
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.addresses.map((x: { id: string }) => x.id)).toEqual([c, b]);
    expect(defaultIds(body.addresses)).toEqual([c]);
  });

  it("deleting a non-default keeps the default", async () => {
    const { cookie, user } = await signedIn();
    const { a, c } = await bookOfThree(user._id);
    const body = await json(await del(c, cookie));
    expect(body.addresses).toHaveLength(2);
    expect(defaultIds(body.addresses)).toEqual([a]);
  });

  it("on a createdAt tie the greater id becomes the default", async () => {
    const { cookie, user } = await signedIn();
    const now = clock.now();
    const ids: string[] = [];
    for (const i of [1, 2, 3]) {
      const res = await addAddress(user._id, addr(i, i === 1), now);
      if (res.ok) ids.push(res.address.id);
    }
    const [a, b, c] = ids as [string, string, string];
    const greater = b > c ? b : c;
    const body = await json(await del(a, cookie));
    expect(defaultIds(body.addresses)).toEqual([greater]);
  });

  it("deleting the last address leaves an empty book", async () => {
    const { cookie, user } = await signedIn();
    const res = await addAddress(user._id, addr(1), clock.now());
    if (!res.ok) throw new Error("seed failed");
    const body = await json(await del(res.address.id, cookie));
    expect(body).toEqual({ addresses: [] });
    expect(await stored(user._id)).toEqual([]);
  });

  it("deleting a twice-removed address answers 404", async () => {
    const { cookie, user } = await signedIn();
    const { b } = await bookOfThree(user._id);
    expect((await del(b, cookie)).status).toBe(200);
    const res = await del(b, cookie);
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: "not_found" });
    expect((await put(b, addr(4), cookie)).status).toBe(404);
  });

  it("a placed order keeps its address snapshot after the address is deleted", async () => {
    const { cookie, user } = await signedIn();
    const { a } = await bookOfThree(user._id);
    const doc = (await stored(user._id)).find((x) => x.id === a)!;
    // An order's snapshot is the stored fields without the address's own id, flag and date.
    const snapshot = Object.fromEntries(
      Object.entries(doc).filter(([k]) => !["id", "isDefault", "createdAt"].includes(k)),
    );
    const order = await seedOrder({ userId: user._id, address: snapshot as never });
    expect((await put(a, addr(8), cookie)).status).toBe(200);
    expect((await del(a, cookie)).status).toBe(200);
    const saved = await (await getDb()).collection(ORDERS_COLLECTION).findOne({ _id: order._id });
    expect(saved!.address).toEqual(snapshot);
  });

  it("answers 403 without an Origin and 401 signed out", async () => {
    const { cookie, user } = await signedIn();
    const { a } = await bookOfThree(user._id);
    expect((await del(a, cookie, { origin: null })).status).toBe(403);
    expect((await del(a)).status).toBe(401);
    expect(await stored(user._id)).toHaveLength(3);
  });
});

describe("POST /api/account/addresses/[id]/default", () => {
  it("makes exactly that address the default", async () => {
    const { cookie, user } = await signedIn();
    const { b } = await bookOfThree(user._id);
    const res = await setDefault(b, cookie);
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.addresses[0].id).toBe(b);
    expect(defaults(body.addresses)).toHaveLength(1);
    expect(defaultIds(await stored(user._id))).toEqual([b]);
  });

  it("answers 403 without an Origin and 401 signed out", async () => {
    const { cookie, user } = await signedIn();
    const { b } = await bookOfThree(user._id);
    expect((await setDefault(b, cookie, { origin: null })).status).toBe(403);
    expect((await setDefault(b)).status).toBe(401);
  });
});

describe("ownership and ids", () => {
  it("another user's address id answers 404 on every route and their book is unchanged", async () => {
    const me = await signedIn();
    const other = await signedIn();
    const { a, b } = await bookOfThree(other.user._id);
    const before = await rawUser(other.user._id);
    for (const res of [
      await put(a, addr(9, true), me.cookie),
      await put(b, addr(9, true), me.cookie),
      await del(a, me.cookie),
      await setDefault(b, me.cookie),
    ]) {
      expect(res.status).toBe(404);
      expect(await json(res)).toEqual({ error: "not_found" });
    }
    expect(await rawUser(other.user._id)).toEqual(before);
  });

  it('a malformed id ("abc", "$where") answers 404', async () => {
    const { cookie, user } = await signedIn();
    await bookOfThree(user._id);
    for (const id of ["abc", "$where", "0123456789ABCDEF01234567"]) {
      for (const res of [
        await put(id, addr(1), cookie),
        await del(id, cookie),
        await setDefault(id, cookie),
      ]) {
        expect(res.status).toBe(404);
        expect(await json(res)).toEqual({ error: "not_found" });
      }
    }
    expect(await stored(user._id)).toHaveLength(3);
  });

  it("the service answers not_found for an id outside the book", async () => {
    const { user } = await signedIn();
    await bookOfThree(user._id);
    const missing = new ObjectId().toHexString();
    const now = clock.now();
    expect(await updateAddress(user._id, missing, addr(1), now)).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(await deleteAddress(user._id, missing, now)).toEqual({ ok: false, error: "not_found" });
    expect(await setDefaultAddress(user._id, missing, now)).toEqual({
      ok: false,
      error: "not_found",
    });
  });
});

describe("rate limit", () => {
  it("shares ACCOUNT_LIMIT: the 61st account mutation in an hour answers 429", async () => {
    const { cookie, user } = await signedIn();
    const { b } = await bookOfThree(user._id);
    for (let i = 0; i < 60; i++) expect((await setDefault(b, cookie)).status).toBe(200);
    const res = await del(b, cookie);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBeTruthy();
  });
});

describe("Review Focus 3: parallel writes", () => {
  it("20 rounds of parallel delete(default), set-default and edit-to-default keep exactly one default", async () => {
    const { user } = await signedIn();
    for (let round = 0; round < 20; round++) {
      await (
        await getDb()
      )
        .collection(USERS_COLLECTION)
        .updateOne({ _id: user._id }, { $set: { addresses: [] } });
      const { a, b, c } = await bookOfThree(user._id);
      const now = clock.now();
      const results = await Promise.all([
        deleteAddress(user._id, a, now),
        setDefaultAddress(user._id, b, now),
        updateAddress(user._id, c, addr(30 + round, true), now),
      ]);
      expect(results.every((r) => r.ok)).toBe(true);
      const book = await stored(user._id);
      expect(book.map((x) => x.id).sort()).toEqual([b, c].sort());
      expect(defaults(book)).toHaveLength(1);
    }
  });
  it("20 rounds of parallel delete(default) and a plain edit keep exactly one default", async () => {
    // The race above always leaves B or C as default, so it cannot see a delete that forgets to
    // pass the default on; here only the delete can provide one.
    const { user } = await signedIn();
    for (let round = 0; round < 20; round++) {
      await (
        await getDb()
      )
        .collection(USERS_COLLECTION)
        .updateOne({ _id: user._id }, { $set: { addresses: [] } });
      const { a, b, c } = await bookOfThree(user._id);
      const now = clock.now();
      await Promise.all([
        deleteAddress(user._id, a, now),
        updateAddress(user._id, b, addr(50 + round, false), now),
      ]);
      expect(defaultIds(await stored(user._id))).toEqual([c]);
    }
  });
  it("20 rounds of a retried POST(X, makeDefault) and a delete of X keep exactly one default", async () => {
    // Review I1: the retry finds X already stored and moves the default to it; a parallel delete
    // of X must not leave the remaining addresses without a default.
    const { user } = await signedIn();
    for (let round = 0; round < 20; round++) {
      await (
        await getDb()
      )
        .collection(USERS_COLLECTION)
        .updateOne({ _id: user._id }, { $set: { addresses: [] } });
      const { b } = await bookOfThree(user._id);
      const now = clock.now();
      const [retry] = await Promise.all([
        addAddress(user._id, addr(2, true), now),
        deleteAddress(user._id, b, now),
      ]);
      const book = await stored(user._id);
      // Invariant: a non-empty book has exactly one default. The delete may legally land after
      // all of the add's writes, so the reported address can be gone; if it is still there, the
      // retry made it the default.
      if (book.length > 0) expect(defaults(book)).toHaveLength(1);
      expect(retry.ok).toBe(true);
      if (retry.ok) {
        const reported = book.find((x) => x.id === retry.address.id);
        if (reported) expect(reported.isDefault).toBe(true);
      }
    }
  });

  it("a delete of X between a retried POST's read and its default write leaves one default", async () => {
    // Deterministic form of the race above: the delete lands exactly after the retry has read X.
    const { user } = await signedIn();
    const { b } = await bookOfThree(user._id);
    const findOne = Collection.prototype.findOne;
    const spy = vi.spyOn(Collection.prototype, "findOne").mockImplementationOnce(async function (
      this: Collection,
      ...args: unknown[]
    ) {
      const doc = await (findOne as (...a: unknown[]) => Promise<unknown>).apply(this, args);
      await deleteAddress(user._id, b, clock.now());
      return doc;
    } as never);
    // Passthrough guard: no write may return a non-empty book without exactly one default (a
    // concurrent checkout read could see it). Fails if the default write loses its
    // "addresses.id" filter and clears the default the delete handed on.
    const findOneAndUpdate = Collection.prototype.findOneAndUpdate;
    const bad: unknown[] = [];
    const writeSpy = vi
      .spyOn(Collection.prototype, "findOneAndUpdate")
      .mockImplementation(async function (this: Collection, ...args: unknown[]) {
        const doc = (await (findOneAndUpdate as (...a: unknown[]) => Promise<unknown>).apply(
          this,
          args,
        )) as { addresses?: { isDefault?: boolean }[] } | null;
        const list = doc?.addresses ?? [];
        if (list.length > 0 && list.filter((x) => x.isDefault).length !== 1) bad.push(list);
        return doc;
      } as never);
    const retry = await addAddress(user._id, addr(2, true), clock.now());
    spy.mockRestore();
    writeSpy.mockRestore();
    expect(bad).toEqual([]);
    const book = await stored(user._id);
    expect(book).toHaveLength(3);
    expect(defaults(book)).toHaveLength(1);
    expect(retry.ok).toBe(true);
    if (retry.ok) {
      expect(retry.address.id).not.toBe(b);
      expect(book.find((x) => x.id === retry.address.id)?.isDefault).toBe(true);
    }
  });

  it("20 rounds of an add and a delete of the default keep exactly one default", async () => {
    const { user } = await signedIn();
    for (let round = 0; round < 20; round++) {
      await (
        await getDb()
      )
        .collection(USERS_COLLECTION)
        .updateOne({ _id: user._id }, { $set: { addresses: [] } });
      const { a } = await bookOfThree(user._id);
      const now = clock.now();
      await Promise.all([
        addAddress(user._id, addr(60 + round, false), now),
        deleteAddress(user._id, a, now),
      ]);
      const book = await stored(user._id);
      expect(book).toHaveLength(3);
      expect(defaults(book)).toHaveLength(1);
    }
  });
});

describe("logging", () => {
  it("logs no address text", async () => {
    const { cookie, user } = await signedIn();
    const res = await addAddress(user._id, addr(0, true), clock.now());
    if (!res.ok) throw new Error("seed failed");
    await put(res.address.id, addr(0), cookie);
    await put(res.address.id, { ...addr(0), mobile: "1" }, cookie);
    await setDefault(res.address.id, cookie);
    await del(res.address.id, cookie);
    await del(res.address.id, cookie);
    const logged = JSON.stringify(logs.flatMap((s) => s.mock.calls));
    for (const text of [SECRET_LINE, "9876543210", "Shahdara", "Asha Rao"]) {
      expect(logged).not.toContain(text);
    }
  });
});
