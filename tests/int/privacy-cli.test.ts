import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { CARTS_COLLECTION } from "@/server/cart/carts";
import { getDb } from "@/server/db/client";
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

  it("a production erase without FILE_STORE=blob refuses up front and deletes nothing", async () => {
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
        "--confirm-production",
      ],
      prod,
    );
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("file_store_required");
    expect(await count(USERS_COLLECTION, { _id: user._id })).toBe(1);
    expect(await requestDoc(requestId)).toMatchObject({ status: "open" });
  }, 60_000);
});
