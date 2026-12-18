import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sendOtp, verifyOtpAndLogin } from "@/server/auth/login";
import { OTP_COLLECTION } from "@/server/auth/otp";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { CARTS_COLLECTION, readCart } from "@/server/cart/carts";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all";
import { getDeps, resetDepsForTests, setDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import { NOTIFICATIONS_COLLECTION } from "@/server/notifications/outbox";
import { ORDERS_COLLECTION, openReturn, type OrderDoc } from "@/server/orders/orders";
import { placeOrder } from "@/server/orders/place";
import { eraseUser, refuseRequest } from "@/server/privacy/erase";
import {
  PRIVACY_REQUESTS_COLLECTION,
  getDeleteRequest,
  openDeleteRequest,
} from "@/server/privacy/requests";
import {
  PRESCRIPTIONS_COLLECTION,
  RX_STAGING_COLLECTION,
} from "@/server/prescriptions/prescriptions";
import { finishRxUpload, startRxUpload } from "@/server/prescriptions/upload";
import { createFakePayments, FAKE_GATEWAY_COLLECTION } from "@/server/providers/fake-payments";
import { OUTBOX_COLLECTION } from "@/server/providers/outbox";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { lastOtpCode } from "../helpers/otp";
import { seedNotification } from "../helpers/notify";
import { fillCart, placeInput, seedOrder, seedRx, seedShopper } from "../helpers/orders";
import { signedIn } from "../helpers/session";
import { jpegWithExif } from "../helpers/rx-fixtures";
import { seedStaff } from "../helpers/staff";

/**
 * `hooks.onAudit` runs as an audit row is about to be written, inside whichever transaction writes
 * it: a test uses it to start the other side of a race while the first is mid-transaction.
 */
const hooks = vi.hoisted(() => ({
  onAudit: null as null | ((action: string) => void | Promise<void>),
  onRxCheck: null as null | (() => Promise<void>),
}));
vi.mock("@/server/privacy/kept", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/privacy/kept")>();
  return {
    ...actual,
    rxReferencedByOrder: async (...args: Parameters<typeof actual.rxReferencedByOrder>) => {
      const hook = hooks.onRxCheck;
      hooks.onRxCheck = null;
      await hook?.();
      return actual.rxReferencedByOrder(...args);
    },
  };
});
vi.mock("@/server/audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/audit")>();
  return {
    ...actual,
    appendAudit: vi.fn(async (...args: Parameters<typeof actual.appendAudit>) => {
      await hooks.onAudit?.(args[0].action);
      return actual.appendAudit(...args);
    }),
  };
});

const AUDIT = "audit_logs";
/** Long enough for the other side of a race to start and reach its first conflicting write. */
const SETTLE_MS = 400;
const settle = () => new Promise<void>((r) => setTimeout(r, SETTLE_MS));
let clock: ReturnType<typeof installClock>;

beforeAll(async () => {
  process.env.ONLINE_PAYMENTS_PREVIEW = "1";
  process.env.OTP_PEPPER = "x".repeat(64);
  resetEnvForTests();
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  delete process.env.ONLINE_PAYMENTS_PREVIEW;
  delete process.env.OTP_PEPPER;
  resetEnvForTests();
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  hooks.onAudit = null;
  hooks.onRxCheck = null;
  resetDepsForTests();
  clock = installClock("2026-12-01T20:00:00Z");
  setDepsForTests({ payments: createFakePayments() });
  vi.spyOn(console, "error").mockImplementation(() => {});
  await clearCollections(
    USERS_COLLECTION,
    SESSIONS_COLLECTION,
    RATE_LIMITS_COLLECTION,
    ORDERS_COLLECTION,
    PRESCRIPTIONS_COLLECTION,
    RX_STAGING_COLLECTION,
    CARTS_COLLECTION,
    NOTIFICATIONS_COLLECTION,
    PRIVACY_REQUESTS_COLLECTION,
    OTP_COLLECTION,
    OUTBOX_COLLECTION,
    FAKE_GATEWAY_COLLECTION,
    AUDIT,
  );
});

const db = async () => getDb();
const erase = (requestId: ObjectId) => eraseUser({ requestId, now: clock.now() });
const auditRows = async (action: string) =>
  (await db()).collection(AUDIT).find({ action }).toArray();
const requestDoc = async (id: ObjectId) =>
  (await db()).collection(PRIVACY_REQUESTS_COLLECTION).findOne({ _id: id });
const count = async (name: string, filter: object = {}) =>
  (await db()).collection(name).countDocuments(filter);

/** A customer with a delivered order on Rx A, an unreferenced Rx B (both with files), a cart, a notification. */
async function seedCustomer() {
  const { user, cookie } = await signedIn();
  const files = getDeps().files;
  const rxA = await seedRx(user._id);
  const rxB = await seedRx(user._id);
  for (const rx of [rxA, rxB])
    await files.put(rx.file.key, new Uint8Array([1, 2, 3]), "image/webp");
  const order = await seedOrder({ userId: user._id, rxId: rxA._id, status: "delivered" });
  await (await db()).collection(CARTS_COLLECTION).insertOne({
    _id: user._id,
    lines: [{ slug: "sacuwin-100", qty: 1 }],
    rev: 2,
    createdAt: clock.now(),
    updatedAt: clock.now(),
  });
  await seedNotification(clock.now(), { userId: user._id, orderId: order._id });
  const { id } = await openDeleteRequest(user._id, clock.now());
  return { user, cookie, rxA, rxB, order, requestId: new ObjectId(id) };
}

describe("eraseUser", () => {
  it("deletes the user, sessions, cart, notifications and the unreferenced Rx with its file; keeps the order and its Rx", async () => {
    const { user, rxA, rxB, order, requestId } = await seedCustomer();
    const res = await erase(requestId);
    expect(res).toEqual({
      ok: true,
      counts: {
        sessions: 1,
        carts: 1,
        prescriptions: 1,
        notifications: 1,
        enquiries: 0,
        enquiriesScrubbed: 0,
        files: 1,
      },
      enquiryIds: { deleted: [], scrubbed: [] },
    });
    expect(await count(USERS_COLLECTION, { _id: user._id })).toBe(0);
    expect(await count(SESSIONS_COLLECTION, { userId: user._id })).toBe(0);
    expect(await count(CARTS_COLLECTION, { _id: user._id })).toBe(0);
    expect(await count(NOTIFICATIONS_COLLECTION, { userId: user._id })).toBe(0);
    expect(await count(PRESCRIPTIONS_COLLECTION, { _id: rxB._id })).toBe(0);
    expect(await getDeps().files.get(rxB.file.key)).toBeNull();
    expect(await count(PRESCRIPTIONS_COLLECTION, { _id: rxA._id })).toBe(1);
    expect(await getDeps().files.get(rxA.file.key)).not.toBeNull();
    expect(await count(ORDERS_COLLECTION, { _id: order._id })).toBe(1);

    expect(await requestDoc(requestId)).toMatchObject({ status: "done", closedAt: clock.now() });
    const rows = await auditRows("privacy.erase");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor: { type: "system" },
      target: { type: "user", id: user._id.toHexString() },
    });
    for (const v of Object.values(rows[0]!.meta as Record<string, unknown>)) {
      expect(typeof v).toBe("number");
    }
    expect(JSON.stringify(rows[0]!.meta)).not.toContain(user.phone!);
  });

  it("a repeat of a done request is not_open and changes nothing", async () => {
    const { requestId } = await seedCustomer();
    await erase(requestId);
    expect(await erase(requestId)).toEqual({ ok: false, error: "not_open" });
    expect(await erase(new ObjectId())).toEqual({ ok: false, error: "not_found" });
    expect(await auditRows("privacy.erase")).toHaveLength(1);
  });

  it("an OTP sign-in with the old phone afterwards makes a new user", async () => {
    const { user, requestId } = await seedCustomer();
    await erase(requestId);
    const phone = user.phone!;
    await sendOtp({ channel: "phone", identifier: phone, ipBucket: "t", now: clock.now() });
    const code = await lastOtpCode(phone);
    const login = await verifyOtpAndLogin({
      channel: "phone",
      identifier: phone,
      code,
      signup: { name: "New Person", adult: true, termsPrivacy: true, marketing: false },
      ipBucket: "t",
      existingToken: null,
      now: clock.now(),
    });
    expect(login).toMatchObject({ ok: true, isNewUser: true });
    if (login.ok) expect(login.user.id).not.toBe(user._id.toHexString());
  });

  it.each(["placed", "pending_payment", "confirmed", "packed", "shipped", "on_hold"] as const)(
    "refuses open_orders for a %s order, marks the request refused and deletes nothing",
    async (status) => {
      const { user, rxB, requestId } = await seedCustomer();
      await seedOrder({ userId: user._id, status });
      expect(await erase(requestId)).toEqual({ ok: false, error: "open_orders" });
      expect(await requestDoc(requestId)).toMatchObject({
        status: "refused",
        reason: "open_orders",
      });
      expect(await count(USERS_COLLECTION, { _id: user._id })).toBe(1);
      expect(await count(SESSIONS_COLLECTION, { userId: user._id })).toBe(1);
      expect(await count(CARTS_COLLECTION, { _id: user._id })).toBe(1);
      expect(await count(NOTIFICATIONS_COLLECTION, { userId: user._id })).toBe(1);
      expect(await count(PRESCRIPTIONS_COLLECTION, { _id: rxB._id })).toBe(1);
      expect(await getDeps().files.get(rxB.file.key)).not.toBeNull();
      expect(await auditRows("privacy.erase")).toHaveLength(0);
      const refuse = await auditRows("privacy.refuse");
      expect(refuse).toHaveLength(1);
      expect(refuse[0]!.meta).toEqual({ reason: "open_orders" });
    },
  );

  it("refuses open_orders while a cancelled order's refund is still pending", async () => {
    const { user, requestId } = await seedCustomer();
    const base = await seedOrder({ userId: user._id, status: "cancelled" });
    await (
      await db()
    )
      .collection<OrderDoc>(ORDERS_COLLECTION)
      .updateOne({ _id: base._id }, { $set: { "payment.status": "refund_pending" } });
    expect(await erase(requestId)).toEqual({ ok: false, error: "open_orders" });
  });

  it("refuses open_orders while a delivered order has an open return", async () => {
    const { user, requestId } = await seedCustomer();
    const base = await seedOrder({ userId: user._id, status: "delivered" });
    const col = (await db()).collection<OrderDoc>(ORDERS_COLLECTION);
    const ret = (status: "open" | "rejected") => ({
      $set: {
        return: {
          reason: "damaged" as const,
          reportedAt: clock.now(),
          openedAt: clock.now(),
          openedBy: new ObjectId(),
          status,
          decidedAt: null,
          decidedBy: null,
          settlement: null,
          note: null,
        },
      },
    });
    await col.updateOne({ _id: base._id }, ret("open"));
    expect(await erase(requestId)).toEqual({ ok: false, error: "open_orders" });
    expect(await count(USERS_COLLECTION, { _id: user._id })).toBe(1);
    expect(await requestDoc(requestId)).toMatchObject({ status: "refused", reason: "open_orders" });
  });

  it("refuses open_orders for an approved COD return until its cash-back is settled", async () => {
    const { user, requestId } = await seedCustomer();
    const base = await seedOrder({ userId: user._id, status: "delivered" });
    const col = (await db()).collection<OrderDoc>(ORDERS_COLLECTION);
    const ret = {
      reason: "damaged" as const,
      reportedAt: clock.now(),
      openedAt: clock.now(),
      openedBy: new ObjectId(),
      status: "approved" as const,
      decidedAt: clock.now(),
      decidedBy: new ObjectId(),
      settlement: "offline" as const,
      note: null,
      settledAt: null,
      settledBy: null,
    };
    await col.updateOne({ _id: base._id }, { $set: { return: ret } });
    expect(await erase(requestId)).toEqual({ ok: false, error: "open_orders" });
    await col.updateOne({ _id: base._id }, { $set: { "return.settledAt": clock.now() } });
    const { id } = await openDeleteRequest(user._id, clock.now());
    expect(await erase(new ObjectId(id))).toMatchObject({ ok: true });
  });

  it("refuses staff_account for a pharmacist", async () => {
    const { user } = await seedStaff("pharmacist");
    const { id } = await openDeleteRequest(user._id, clock.now());
    expect(await erase(new ObjectId(id))).toEqual({ ok: false, error: "staff_account" });
    expect(await requestDoc(new ObjectId(id))).toMatchObject({
      status: "refused",
      reason: "staff_account",
    });
    expect(await count(USERS_COLLECTION, { _id: user._id })).toBe(1);
  });

  it("a request whose user is already gone is closed done, and sweeps what is left of that user", async () => {
    const { user, rxA, rxB, requestId } = await seedCustomer();
    await (await db()).collection(USERS_COLLECTION).deleteOne({ _id: user._id });
    expect(await erase(requestId)).toEqual({
      ok: true,
      counts: {
        sessions: 1,
        carts: 1,
        prescriptions: 1,
        notifications: 1,
        enquiries: 0,
        enquiriesScrubbed: 0,
        files: 1,
      },
      enquiryIds: { deleted: [], scrubbed: [] },
    });
    expect(await requestDoc(requestId)).toMatchObject({ status: "done" });
    expect(await count(SESSIONS_COLLECTION, { userId: user._id })).toBe(0);
    expect(await count(CARTS_COLLECTION, { _id: user._id })).toBe(0);
    expect(await count(NOTIFICATIONS_COLLECTION, { userId: user._id })).toBe(0);
    expect(await count(PRESCRIPTIONS_COLLECTION, { _id: rxB._id })).toBe(0);
    expect(await getDeps().files.get(rxB.file.key)).toBeNull();
    expect(await count(PRESCRIPTIONS_COLLECTION, { _id: rxA._id })).toBe(1);
  });

  it("a request whose user is already gone and has nothing left reports zero counts", async () => {
    const { user } = await signedIn();
    const { id } = await openDeleteRequest(user._id, clock.now());
    await (await db()).collection(USERS_COLLECTION).deleteOne({ _id: user._id });
    await (await db()).collection(SESSIONS_COLLECTION).deleteMany({ userId: user._id });
    expect(await erase(new ObjectId(id))).toEqual({
      ok: true,
      counts: {
        sessions: 0,
        carts: 0,
        prescriptions: 0,
        notifications: 0,
        enquiries: 0,
        enquiriesScrubbed: 0,
        files: 0,
      },
      enquiryIds: { deleted: [], scrubbed: [] },
    });
  });

  it("counts no cart for a user who had none (the erase's marker is not one)", async () => {
    const { user, requestId } = await seedCustomer();
    await (await db()).collection(CARTS_COLLECTION).deleteOne({ _id: user._id });
    const res = await erase(requestId);
    expect(res).toMatchObject({ ok: true, counts: { carts: 0 } });
    expect(await count(CARTS_COLLECTION, { _id: user._id })).toBe(0);
    const [row] = await auditRows("privacy.erase");
    expect(row!.meta).toMatchObject({ carts: 0 });
  });

  it("deletes the user's unused upload slots", async () => {
    const { user, requestId } = await seedCustomer();
    const started = await startRxUpload({ userId: user._id, ipBucket: "t", now: clock.now() });
    expect(started.ok).toBe(true);
    expect(await count(RX_STAGING_COLLECTION, { userId: user._id })).toBe(1);
    await erase(requestId);
    expect(await count(RX_STAGING_COLLECTION, { userId: user._id })).toBe(0);
  });

  it("a file the store cannot delete is logged by error name and the erase still succeeds", async () => {
    const { rxB, requestId } = await seedCustomer();
    const files = getDeps().files;
    setDepsForTests({
      files: {
        ...files,
        kind: files.kind,
        get: files.get,
        put: files.put,
        list: files.list,
        delete: async (key: string) => {
          if (key === rxB.file.key) throw new TypeError("boom with a file key");
          await files.delete(key);
        },
      },
    });
    const res = await erase(requestId);
    expect(res).toMatchObject({ ok: true, counts: { prescriptions: 1, files: 0 } });
    expect(await requestDoc(requestId)).toMatchObject({ status: "done" });
    // The error's class reaches the line (P12 M3: `err` is a reserved key the logger drops).
    const line = vi
      .mocked(console.error)
      .mock.calls.map((c) => String(c[0]))
      .find((t) => t.includes("erase file"));
    expect(JSON.parse(line!)).toMatchObject({
      event: "erase file delete failed",
      err: "TypeError",
    });
    expect(line).not.toContain(rxB.file.key);
  });
});

describe("refuseRequest", () => {
  it("a refused request can be asked again, and getDeleteRequest returns the latest", async () => {
    const { user } = await signedIn();
    const first = await openDeleteRequest(user._id, clock.now());
    expect(
      await refuseRequest({ requestId: new ObjectId(first.id), reason: "other", now: clock.now() }),
    ).toEqual({ ok: true });
    clock.advance(1000);
    const second = await openDeleteRequest(user._id, clock.now());
    expect(second.created).toBe(true);
    expect(second.id).not.toBe(first.id);
    expect((await getDeleteRequest(user._id))?.id).toBe(second.id);
  });

  it("closes an open request as refused with the reason and audits it", async () => {
    const { user } = await signedIn();
    const { id } = await openDeleteRequest(user._id, clock.now());
    expect(
      await refuseRequest({ requestId: new ObjectId(id), reason: "legal_hold", now: clock.now() }),
    ).toEqual({ ok: true });
    expect(await requestDoc(new ObjectId(id))).toMatchObject({
      status: "refused",
      reason: "legal_hold",
      closedAt: clock.now(),
    });
    expect((await auditRows("privacy.refuse"))[0]!.meta).toEqual({ reason: "legal_hold" });
    expect(
      await refuseRequest({ requestId: new ObjectId(id), reason: "other", now: clock.now() }),
    ).toEqual({ ok: false, error: "not_open" });
    expect(
      await refuseRequest({ requestId: new ObjectId(), reason: "other", now: clock.now() }),
    ).toEqual({ ok: false, error: "not_found" });
  });
});

/**
 * How a placement that lost to an erase is refused, depending on where it was when the erase
 * committed: `cart_changed` (it read the cart, then found it written or gone), or `cart_empty`,
 * `address_not_found` or `rx_not_found` (it started after the commit and read nothing of the
 * user). Which one is interleaving order, so a round accepts any of them. A throw is never one.
 */
const AFTER_ERASE_REFUSALS = ["cart_changed", "cart_empty", "address_not_found", "rx_not_found"];

/** The invariant of Review Focus 5 after one parallel round. */
async function expectConsistent(
  s: Awaited<ReturnType<typeof seedShopper>>,
  requestId: ObjectId,
  erased: Awaited<ReturnType<typeof eraseUser>>,
  placed: Awaited<ReturnType<typeof placeOrder>>,
) {
  const orders = await count(ORDERS_COLLECTION, { userId: s.user._id });
  const userExists = (await count(USERS_COLLECTION, { _id: s.user._id })) === 1;
  if (erased.ok) {
    expect(orders, "an order exists for an erased user").toBe(0);
    expect(userExists).toBe(false);
    expect(placed.ok, "a placement against an erased user must be refused").toBe(false);
    expect(await requestDoc(requestId)).toMatchObject({ status: "done" });
  } else {
    expect(erased).toEqual({ ok: false, error: "open_orders" });
    expect(orders).toBe(1);
    expect(userExists).toBe(true);
    expect(placed.ok).toBe(true);
    expect(
      await readCart(s.user._id),
      "a placement succeeded with its cart deleted",
    ).not.toBeNull();
    expect(await requestDoc(requestId)).toMatchObject({ status: "refused" });
  }
}

/** After an erase: the only Rx of the user is the one an order references, and so is the only file. */
async function expectNothingLeft(userId: ObjectId, keptRx: ObjectId) {
  const left = await (await db()).collection(PRESCRIPTIONS_COLLECTION).find({ userId }).toArray();
  expect(left.map((r) => String(r._id))).toEqual([String(keptRx)]);
  const rxKeys = (await getDeps().files.list("rx/", { cursor: null, limit: 1000 })).items.map(
    (i) => i.key,
  );
  expect(rxKeys.filter((k) => k.startsWith(`rx/${userId.toHexString()}/`))).toEqual([
    left[0]!.file.key,
  ]);
}

describe("erase racing a placement (Review Focus 5)", () => {
  it.each(["cod", "prepaid"] as const)(
    "an erase that starts while a %s placement is mid-transaction ends open_orders",
    async (method) => {
      const s = await seedShopper();
      const { id } = await openDeleteRequest(s.user._id, clock.now());
      const requestId = new ObjectId(id);
      let erasing: ReturnType<typeof erase> | undefined;
      hooks.onAudit = async (action) => {
        if (action !== "order.place") return;
        hooks.onAudit = null;
        erasing = erase(requestId); // not awaited: it conflicts until the placement commits
        await settle();
      };
      const input = await placeInput(s, { method });
      const placed = await placeOrder({ user: s.user, input, now: clock.now() });
      expect(erasing).toBeDefined();
      await expectConsistent(s, requestId, await erasing!, placed);
      expect(placed.ok).toBe(true);
    },
  );

  it.each(["cod", "prepaid"] as const)(
    "a %s placement that starts while the erase is mid-transaction is refused",
    async (method) => {
      const s = await seedShopper();
      const { id } = await openDeleteRequest(s.user._id, clock.now());
      const requestId = new ObjectId(id);
      const input = await placeInput(s, { method });
      let placing: ReturnType<typeof placeOrder> | undefined;
      hooks.onAudit = async (action) => {
        if (action !== "privacy.erase") return;
        hooks.onAudit = null;
        placing = placeOrder({ user: s.user, input, now: clock.now() }); // conflicts until the erase commits
        await settle();
      };
      const erased = await erase(requestId);
      expect(placing).toBeDefined();
      await expectConsistent(s, requestId, erased, await placing!);
      expect(erased.ok).toBe(true);
    },
  );

  it("an Rx upload finishing while the erase runs leaves no Rx and no file of the erased user", async () => {
    const { user, rxA, requestId } = await seedCustomer();
    const started = await startRxUpload({ userId: user._id, ipBucket: "t", now: clock.now() });
    if (!started.ok) throw new Error("start refused");
    await getDeps().files.put(started.key, await jpegWithExif(), "application/octet-stream");
    let erasing: ReturnType<typeof erase> | undefined;
    hooks.onAudit = async (action) => {
      if (action !== "rx.upload") return;
      hooks.onAudit = null;
      erasing = erase(requestId); // not awaited: it conflicts until the finish commits
      await settle();
    };
    const finished = await finishRxUpload({
      userId: user._id,
      role: "customer",
      body: { stagingId: started.stagingId, patientName: "Asha Kulkarni", declaration: true },
      now: clock.now(),
    });
    expect(erasing).toBeDefined();
    expect(finished.ok).toBe(true);
    expect((await erasing!).ok).toBe(true);
    await expectNothingLeft(user._id, rxA._id);
  });

  it("an Rx upload that starts finishing while the erase is mid-transaction is refused as expired", async () => {
    const { user, rxA, requestId } = await seedCustomer();
    const started = await startRxUpload({ userId: user._id, ipBucket: "t", now: clock.now() });
    if (!started.ok) throw new Error("start refused");
    await getDeps().files.put(started.key, await jpegWithExif(), "application/octet-stream");
    let finishing: ReturnType<typeof finishRxUpload> | undefined;
    hooks.onAudit = async (action) => {
      if (action !== "privacy.erase") return;
      hooks.onAudit = null;
      finishing = finishRxUpload({
        userId: user._id,
        role: "customer",
        body: { stagingId: started.stagingId, patientName: "Asha Kulkarni", declaration: true },
        now: clock.now(),
      });
      await settle();
    };
    expect((await erase(requestId)).ok).toBe(true);
    expect(await finishing!).toMatchObject({ ok: false });
    await expectNothingLeft(user._id, rxA._id);
  });

  it("a placement that starts after the erase committed is refused, not crashed", async () => {
    const s = await seedShopper();
    const { id } = await openDeleteRequest(s.user._id, clock.now());
    const input = await placeInput(s);
    expect((await erase(new ObjectId(id))).ok).toBe(true);
    const placed = await placeOrder({ user: s.user, input, now: clock.now() });
    expect(placed.ok).toBe(false);
    expect(AFTER_ERASE_REFUSALS).toContain((placed as { error: string }).error);
    expect(await count(ORDERS_COLLECTION, { userId: s.user._id })).toBe(0);
  });

  it("a cart created after the erase began cannot slip an order past it", async () => {
    // The user had no cart when the erase's transaction started. An add and a prepaid placement
    // then run to commit, before the erase reaches the cart. The erase read no order, and the
    // cart it would delete is not in its snapshot: it must still conflict, not report ok.
    const s = await seedShopper();
    await (await db()).collection(CARTS_COLLECTION).deleteOne({ _id: s.user._id });
    const { id } = await openDeleteRequest(s.user._id, clock.now());
    const requestId = new ObjectId(id);
    let placed: Awaited<ReturnType<typeof placeOrder>> | undefined;
    hooks.onRxCheck = async () => {
      await fillCart(s.user._id, [["sacuwin-100", 2]]);
      placed = await placeOrder({
        user: s.user,
        input: await placeInput(s, { method: "prepaid" }),
        now: clock.now(),
      });
    };
    const erased = await erase(requestId);
    expect(placed?.ok).toBe(true);
    expect(erased).toEqual({ ok: false, error: "open_orders" });
    expect(await count(ORDERS_COLLECTION, { userId: s.user._id })).toBe(1);
    expect(await count(USERS_COLLECTION, { _id: s.user._id })).toBe(1);
  });

  it("20 rounds of a parallel erase and placement (10 COD, 10 prepaid) never break the invariant", async () => {
    // A placement that throws rejects the Promise.all and fails the test: a crash is never an
    // acceptable outcome of losing the race, only a refusal is.
    const outcomes = { erased: 0, refused: 0 };
    for (let round = 0; round < 20; round++) {
      const s = await seedShopper();
      const { id } = await openDeleteRequest(s.user._id, clock.now());
      const requestId = new ObjectId(id);
      const input = await placeInput(s, { method: round % 2 === 0 ? "cod" : "prepaid" });
      const [erased, placed] = await Promise.all([
        erase(requestId),
        placeOrder({ user: s.user, input, now: clock.now() }),
      ]);
      await expectConsistent(s, requestId, erased, placed);
      if (erased.ok) {
        expect(AFTER_ERASE_REFUSALS).toContain((placed as { error: string }).error);
        outcomes.erased++;
      } else {
        outcomes.refused++;
      }
    }
    console.info(
      `erase vs placement, 20 rounds: erased ${outcomes.erased}, refused ${outcomes.refused}`,
    );
  }, 120_000);
});

describe("erase racing a staff openReturn (H16 m13)", () => {
  /** A customer with nothing unfinished but one delivered COD order, and an open delete request. */
  async function delivered() {
    const s = await seedShopper();
    const order = await seedOrder({ userId: s.user._id, status: "delivered" });
    const { id } = await openDeleteRequest(s.user._id, clock.now());
    return { s, order, requestId: new ObjectId(id) };
  }
  const open = (order: OrderDoc) =>
    openReturn({
      orderId: order._id,
      rev: order.rev,
      reason: "damaged",
      reportedAt: clock.now(),
      note: null,
      now: clock.now(),
      actor: { type: "user", userId: new ObjectId(), role: "operations" },
    });

  /** Either the erase won and no return exists, or the return won and the erase was refused. */
  async function expectOneWinner(
    s: Awaited<ReturnType<typeof seedShopper>>,
    order: OrderDoc,
    erased: Awaited<ReturnType<typeof eraseUser>>,
    opened: Awaited<ReturnType<typeof openReturn>>,
  ) {
    const row = await (
      await db()
    )
      .collection<OrderDoc>(ORDERS_COLLECTION)
      .findOne({ _id: order._id });
    const userExists = (await count(USERS_COLLECTION, { _id: s.user._id })) === 1;
    if (erased.ok) {
      expect(userExists).toBe(false);
      expect(opened, "a return opened on an erased customer's order").toBe("customer_erased");
      expect(row?.return, "a return opened on an erased customer's order").toBeUndefined();
    } else {
      expect(erased).toEqual({ ok: false, error: "open_orders" });
      expect(userExists).toBe(true);
      expect(row?.return?.status).toBe("open");
    }
  }

  it("an openReturn that starts while the erase is mid-transaction is refused", async () => {
    const { s, order, requestId } = await delivered();
    let opening: ReturnType<typeof open> | undefined;
    hooks.onAudit = async (action) => {
      if (action !== "privacy.erase") return;
      hooks.onAudit = null;
      opening = open(order); // conflicts until the erase commits
      await settle();
    };
    const erased = await erase(requestId);
    expect(opening).toBeDefined();
    const opened = await opening!;
    expect(erased.ok).toBe(true);
    await expectOneWinner(s, order, erased, opened);
  });

  it("an erase that starts while an openReturn is mid-transaction ends open_orders", async () => {
    const { s, order, requestId } = await delivered();
    let erasing: ReturnType<typeof erase> | undefined;
    hooks.onAudit = async (action) => {
      if (action !== "return.open") return;
      hooks.onAudit = null;
      erasing = erase(requestId); // conflicts until the return commits
      await settle();
    };
    const opened = await open(order);
    expect(erasing).toBeDefined();
    const erased = await erasing!;
    expect(opened).toMatchObject({ return: { status: "open" } });
    await expectOneWinner(s, order, erased, opened);
  });

  it("10 rounds of a parallel erase and openReturn never leave a return on an erased customer", async () => {
    for (let round = 0; round < 10; round++) {
      const { s, order, requestId } = await delivered();
      const [erased, opened] = await Promise.all([erase(requestId), open(order)]);
      await expectOneWinner(s, order, erased, opened);
    }
  }, 120_000);
});
