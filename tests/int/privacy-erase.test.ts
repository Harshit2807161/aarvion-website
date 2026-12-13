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
import { ORDERS_COLLECTION, type OrderDoc } from "@/server/orders/orders";
import { placeOrder } from "@/server/orders/place";
import { eraseUser, refuseRequest } from "@/server/privacy/erase";
import {
  PRIVACY_REQUESTS_COLLECTION,
  getDeleteRequest,
  openDeleteRequest,
} from "@/server/privacy/requests";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import { createFakePayments, FAKE_GATEWAY_COLLECTION } from "@/server/providers/fake-payments";
import { OUTBOX_COLLECTION } from "@/server/providers/outbox";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { lastOtpCode } from "../helpers/otp";
import { seedNotification } from "../helpers/notify";
import { fillCart, placeInput, seedOrder, seedRx, seedShopper } from "../helpers/orders";
import { runPnpm } from "../helpers/run-script";
import { signedIn } from "../helpers/session";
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
      counts: { sessions: 1, carts: 1, prescriptions: 1, notifications: 1, files: 1 },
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

  it("a request whose user is already gone is closed done with nothing deleted", async () => {
    const { user, requestId } = await seedCustomer();
    await (await db()).collection(USERS_COLLECTION).deleteOne({ _id: user._id });
    expect(await erase(requestId)).toEqual({
      ok: true,
      counts: { sessions: 0, carts: 0, prescriptions: 0, notifications: 0, files: 0 },
    });
    expect(await requestDoc(requestId)).toMatchObject({ status: "done" });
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

/** The invariant of Review Focus 5 after one parallel round. */
async function expectConsistent(
  s: Awaited<ReturnType<typeof seedShopper>>,
  requestId: ObjectId,
  erased: Awaited<ReturnType<typeof eraseUser>>,
  placed: Awaited<ReturnType<typeof placeOrder>> | "threw",
) {
  const orders = await count(ORDERS_COLLECTION, { userId: s.user._id });
  const userExists = (await count(USERS_COLLECTION, { _id: s.user._id })) === 1;
  if (erased.ok) {
    expect(orders, "an order exists for an erased user").toBe(0);
    expect(userExists).toBe(false);
    expect(placed === "threw" ? false : placed.ok).toBe(false);
    expect(await requestDoc(requestId)).toMatchObject({ status: "done" });
  } else {
    expect(erased).toEqual({ ok: false, error: "open_orders" });
    expect(orders).toBe(1);
    expect(userExists).toBe(true);
    expect(placed === "threw" ? false : placed.ok).toBe(true);
    expect(
      await readCart(s.user._id),
      "a placement succeeded with its cart deleted",
    ).not.toBeNull();
    expect(await requestDoc(requestId)).toMatchObject({ status: "refused" });
  }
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
    const outcomes = { erased: 0, refused: 0 };
    for (let round = 0; round < 20; round++) {
      const s = await seedShopper();
      const { id } = await openDeleteRequest(s.user._id, clock.now());
      const requestId = new ObjectId(id);
      const input = await placeInput(s, { method: round % 2 === 0 ? "cod" : "prepaid" });
      const [erased, placed] = await Promise.all([
        erase(requestId),
        placeOrder({ user: s.user, input, now: clock.now() }).catch(() => "threw" as const),
      ]);
      await expectConsistent(s, requestId, erased, placed);
      outcomes[erased.ok ? "erased" : "refused"]++;
    }
    expect(outcomes.erased + outcomes.refused).toBe(20);
  }, 120_000);
});

describe("pnpm privacy", () => {
  const env = () => ({ ...process.env });
  const run = (...args: string[]) => runPnpm(["--silent", "privacy", ...args], env());

  it("list prints open requests as ids only", async () => {
    const { user, requestId } = await seedCustomer();
    const res = await run("list");
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain(requestId.toHexString());
    expect(res.stdout).toContain(user._id.toHexString());
    expect(res.stdout).not.toContain(user.phone!);
  }, 60_000);

  it("--confirm with the wrong id exits 1 and changes nothing", async () => {
    const { user, requestId } = await seedCustomer();
    const res = await run(
      "erase",
      "--request",
      requestId.toHexString(),
      "--confirm",
      new ObjectId().toHexString(),
    );
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("confirm_mismatch");
    expect(await count(USERS_COLLECTION, { _id: user._id })).toBe(1);
    expect(await requestDoc(requestId)).toMatchObject({ status: "open" });
    const none = await run("erase", "--request", requestId.toHexString());
    expect(none.status).toBe(1);
    expect(await count(USERS_COLLECTION, { _id: user._id })).toBe(1);
  }, 60_000);

  it("erases with the right id, prints counts and never the phone", async () => {
    const { user, requestId } = await seedCustomer();
    const res = await run(
      "erase",
      "--request",
      requestId.toHexString(),
      "--confirm",
      user._id.toHexString(),
    );
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain("erased");
    expect(res.stderr).toContain("database:");
    for (const out of [res.stdout, res.stderr]) expect(out).not.toContain(user.phone!);
    expect(await count(USERS_COLLECTION, { _id: user._id })).toBe(0);
    expect(await requestDoc(requestId)).toMatchObject({ status: "done" });
  }, 60_000);

  it("a refusal exits 1 with its code", async () => {
    const { user, requestId } = await seedCustomer();
    await seedOrder({ userId: user._id, status: "shipped" });
    const res = await run(
      "erase",
      "--request",
      requestId.toHexString(),
      "--confirm",
      user._id.toHexString(),
    );
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("open_orders");
    expect(await count(USERS_COLLECTION, { _id: user._id })).toBe(1);
  }, 60_000);

  it("refuse closes the request with the reason; a bad reason exits 1", async () => {
    const { user } = await signedIn();
    const { id } = await openDeleteRequest(user._id, clock.now());
    const bad = await run("refuse", "--request", id, "--reason", "staff_account");
    expect(bad.status).toBe(1);
    const ok = await run("refuse", "--request", id, "--reason", "legal_hold");
    expect(ok.status, ok.stderr).toBe(0);
    expect(await requestDoc(new ObjectId(id))).toMatchObject({
      status: "refused",
      reason: "legal_hold",
    });
  }, 60_000);

  it("refuses to write to production without --confirm-production", async () => {
    const { user, requestId } = await seedCustomer();
    const prod = { ...env(), MONGODB_DB: "aarvion_prod", VERCEL_ENV: "production" };
    const res = await runPnpm(
      [
        "--silent",
        "privacy",
        "erase",
        "--request",
        requestId.toHexString(),
        "--confirm",
        user._id.toHexString(),
      ],
      prod,
    );
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("production_confirm_required");
    expect(await count(USERS_COLLECTION, { _id: user._id })).toBe(1);
  }, 60_000);
});
