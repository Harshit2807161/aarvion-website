import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { CARTS_COLLECTION } from "@/server/cart/carts";
import { getDb, getMongoClient } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all";
import { getDeps, resetDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import { NOTIFICATIONS_COLLECTION } from "@/server/notifications/outbox";
import { ORDERS_COLLECTION } from "@/server/orders/orders";
import { PRIVACY_REQUESTS_COLLECTION, openDeleteRequest } from "@/server/privacy/requests";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedNotification } from "../helpers/notify";
import { seedOrder, seedRx } from "../helpers/orders";
import { runPnpm } from "../helpers/run-script";
import { signedIn } from "../helpers/session";

/**
 * `pnpm privacy` as the owner runs it, in a child process against the in-memory replica set. The
 * erase itself is tested in privacy-erase.test.ts; these cover the command's guards and output.
 */
let clock: ReturnType<typeof installClock>;

beforeAll(async () => {
  process.env.OTP_PEPPER = "x".repeat(64);
  resetEnvForTests();
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  delete process.env.OTP_PEPPER;
  resetEnvForTests();
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  resetDepsForTests();
  clock = installClock("2026-12-01T20:00:00Z");
  await clearCollections(
    USERS_COLLECTION,
    SESSIONS_COLLECTION,
    RATE_LIMITS_COLLECTION,
    ORDERS_COLLECTION,
    PRESCRIPTIONS_COLLECTION,
    CARTS_COLLECTION,
    NOTIFICATIONS_COLLECTION,
    PRIVACY_REQUESTS_COLLECTION,
    "enquiries",
    "audit_logs",
  );
});

const db = async () => getDb();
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
    expect(none.stderr).toContain("confirm_mismatch");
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

  it("prints the ids of the enquiries it deleted or scrubbed, for the inbox clean-up", async () => {
    const { user, requestId } = await seedCustomer();
    const d = await db();
    await d
      .collection(USERS_COLLECTION)
      .updateOne(
        { _id: user._id },
        { $set: { email: "asha@example.com", emailVerifiedAt: clock.now() } },
      );
    const base = {
      kind: "bulk",
      name: "Asha Verma",
      request: "Forty packs a month.",
      notified: true,
    };
    const dates = {
      status: "new",
      createdAt: clock.now(),
      expiresAt: new Date(clock.now().getTime() + 86_400_000),
    };
    const own = await d
      .collection("enquiries")
      .insertOne({ ...base, ...dates, phone: user.phone, email: "asha@example.com" });
    const shared = await d
      .collection("enquiries")
      .insertOne({ ...base, ...dates, phone: user.phone, email: "clinic@example.com" });
    const res = await run(
      "erase",
      "--request",
      requestId.toHexString(),
      "--confirm",
      user._id.toHexString(),
    );
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain(`enquiries deleted: ${own.insertedId.toHexString()}`);
    expect(res.stdout).toContain(`enquiries scrubbed: ${shared.insertedId.toHexString()}`);
    for (const out of [res.stdout, res.stderr]) {
      expect(out).not.toContain(user.phone!);
      expect(out).not.toContain("asha@example.com");
    }
  }, 60_000);

  it("a refusal exits 2 with its code", async () => {
    const { user, requestId } = await seedCustomer();
    await seedOrder({ userId: user._id, status: "shipped" });
    const res = await run(
      "erase",
      "--request",
      requestId.toHexString(),
      "--confirm",
      user._id.toHexString(),
    );
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("open_orders");
    expect(await count(USERS_COLLECTION, { _id: user._id })).toBe(1);
  }, 60_000);

  it("refuse closes the request with the reason; a bad reason exits 1 with bad_reason", async () => {
    const { user } = await signedIn();
    const { id } = await openDeleteRequest(user._id, clock.now());
    const bad = await run("refuse", "--request", id, "--reason", "staff_account");
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("bad_reason");
    const ok = await run("refuse", "--request", id, "--reason", "legal_hold");
    expect(ok.status, ok.stderr).toBe(0);
    expect(await requestDoc(new ObjectId(id))).toMatchObject({
      status: "refused",
      reason: "legal_hold",
    });
  }, 60_000);

  it("answers not_found for an unknown request and not_open for a closed one", async () => {
    const unknown = new ObjectId().toHexString();
    const missing = await run("refuse", "--request", unknown, "--reason", "other");
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("not_found");
    const lookup = await run("erase", "--request", unknown, "--confirm", unknown);
    expect(lookup.status).toBe(1);
    expect(lookup.stderr).toContain("not_found");

    const { user, requestId } = await seedCustomer();
    const done = await run(
      "erase",
      "--request",
      requestId.toHexString(),
      "--confirm",
      user._id.toHexString(),
    );
    expect(done.status, done.stderr).toBe(0);
    const again = await run(
      "erase",
      "--request",
      requestId.toHexString(),
      "--confirm",
      user._id.toHexString(),
    );
    expect(again.status).toBe(1);
    expect(again.stderr).toContain("not_open");
    const refuse = await run("refuse", "--request", requestId.toHexString(), "--reason", "other");
    expect(refuse.status).toBe(1);
    expect(refuse.stderr).toContain("not_open");
  }, 120_000);

  it.each([
    ["an unknown command", ["wipe"]],
    ["no command", []],
    ["a malformed request id", ["erase", "--request", "nope", "--confirm", "x"]],
    ["an unknown flag", ["list", "--force"]],
  ])(
    "%s exits 1 with bad_usage and the usage text",
    async (_name, args) => {
      const res = await run(...args);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain("bad_usage");
      expect(res.stderr).toContain("usage:");
    },
    60_000,
  );

  describe("the production guard", () => {
    /** The production database on the same server the child process writes to. */
    const PROD_DB = "aarvion_prod";
    const prodDb = async () => (await getMongoClient()).db(PROD_DB);

    async function seedProdRequest() {
      const userId = new ObjectId();
      const requestId = new ObjectId();
      const d = await prodDb();
      await d.collection(USERS_COLLECTION).insertOne({ _id: userId, role: "customer" } as never);
      await d.collection(PRIVACY_REQUESTS_COLLECTION).insertOne({
        _id: requestId,
        userId,
        kind: "delete",
        status: "open",
        reason: null,
        createdAt: clock.now(),
        closedAt: null,
      } as never);
      return { userId, requestId };
    }
    async function expectUntouched(userId: ObjectId, requestId: ObjectId) {
      const d = await prodDb();
      expect(await d.collection(USERS_COLLECTION).countDocuments({ _id: userId })).toBe(1);
      expect(
        await d.collection(PRIVACY_REQUESTS_COLLECTION).findOne({ _id: requestId }),
      ).toMatchObject({
        status: "open",
      });
    }
    const runProd = (
      requestId: ObjectId,
      userId: ObjectId,
      extraEnv: Record<string, string | undefined>,
      extraArgs: string[] = [],
    ) => {
      const e: NodeJS.ProcessEnv = { ...env(), MONGODB_DB: PROD_DB, ...extraEnv };
      for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
      return runPnpm(
        [
          "--silent",
          "privacy",
          "erase",
          "--request",
          requestId.toHexString(),
          "--confirm",
          userId.toHexString(),
          ...extraArgs,
        ],
        e,
      );
    };

    beforeEach(async () => {
      const d = await prodDb();
      await d.collection(USERS_COLLECTION).deleteMany({});
      await d.collection(PRIVACY_REQUESTS_COLLECTION).deleteMany({});
    });

    it("trips on the database name alone (a laptop pointed at aarvion_prod)", async () => {
      const { userId, requestId } = await seedProdRequest();
      const res = await runProd(requestId, userId, {
        VERCEL_ENV: undefined,
        NODE_ENV: undefined,
      });
      expect(res.status).toBe(1);
      expect(res.stderr).toContain("production_confirm_required");
      await expectUntouched(userId, requestId);
    }, 60_000);

    it("trips on VERCEL_ENV=production too", async () => {
      const { userId, requestId } = await seedProdRequest();
      const res = await runProd(requestId, userId, { VERCEL_ENV: "production" });
      expect(res.status).toBe(1);
      expect(res.stderr).toContain("production_confirm_required");
      await expectUntouched(userId, requestId);
    }, 60_000);

    it("refuses with file_store_required without FILE_STORE=blob", async () => {
      const { userId, requestId } = await seedProdRequest();
      const res = await runProd(requestId, userId, {}, ["--confirm-production"]);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain("file_store_required");
      await expectUntouched(userId, requestId);
    }, 60_000);

    it("refuses with file_store_required for blob without a token", async () => {
      const { userId, requestId } = await seedProdRequest();
      const res = await runProd(
        requestId,
        userId,
        { FILE_STORE: "blob", BLOB_READ_WRITE_TOKEN: undefined },
        ["--confirm-production"],
      );
      expect(res.status).toBe(1);
      expect(res.stderr).toContain("file_store_required");
      await expectUntouched(userId, requestId);
    }, 60_000);

    it("refuses with file_store_unavailable when getDeps() would throw, before erasing", async () => {
      // Blob and a token pass the file-store check, but the mock SMS and email providers are
      // refused where production rules apply, so every post-commit file delete would fail.
      const { userId, requestId } = await seedProdRequest();
      const res = await runProd(
        requestId,
        userId,
        {
          FILE_STORE: "blob",
          BLOB_READ_WRITE_TOKEN: "test-token-not-real",
          SMS_PROVIDER: undefined,
          EMAIL_PROVIDER: undefined,
        },
        ["--confirm-production"],
      );
      expect(res.status).toBe(1);
      expect(res.stderr).toContain("file_store_unavailable");
      await expectUntouched(userId, requestId);
    }, 60_000);
  });
});
