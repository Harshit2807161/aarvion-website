import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, getMongoClient } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests } from "@/server/deps";
import {
  NOTIFICATIONS_COLLECTION,
  claimNext,
  enqueueNotification,
  listForOrder,
  recoverExpiredLeases,
  settle,
  type NotificationDoc,
} from "@/server/notifications/outbox";
import { OUTBOX_TTL_MS, SEND_LEASE_MS, TOTAL_SENDS } from "@/server/notifications/rules";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { NOTIFY_VARS, seedNotification } from "../helpers/notify";
import { signedIn } from "../helpers/session";

let clock: ReturnType<typeof installClock>;
const col = async () => (await getDb()).collection<NotificationDoc>(NOTIFICATIONS_COLLECTION);
const all = async () => (await col()).find().sort({ channel: 1 }).toArray();
const reread = async (id: ObjectId) => (await (await col()).findOne({ _id: id }))!;

beforeAll(async () => {
  vi.stubEnv("APP_URL", "https://x.test");
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  clock = installClock("2026-12-01T05:00:00Z");
  await clearCollections(NOTIFICATIONS_COLLECTION, "users", "sessions");
});

function enqueue(
  orderId: ObjectId,
  extra: Partial<Parameters<typeof enqueueNotification>[0]> = {},
) {
  return enqueueNotification({
    key: { orderId, seq: 0 },
    type: "order_placed",
    userId: new ObjectId(),
    vars: { ...NOTIFY_VARS },
    now: clock.now(),
    ...extra,
  });
}

describe("enqueueNotification", () => {
  it("writes one pending document per channel with its dedupe key", async () => {
    const orderId = new ObjectId();
    await enqueue(orderId);
    const docs = await all();
    expect(docs.map((d) => [d.channel, d.dedupeKey])).toEqual([
      ["email", `order:${orderId.toHexString()}:0:email`],
      ["sms", `order:${orderId.toHexString()}:0:sms`],
    ]);
    for (const d of docs) {
      expect(d).toMatchObject({
        type: "order_placed",
        orderId,
        status: "pending",
        attempts: 0,
        nextAttemptAt: clock.now(),
        leaseUntil: null,
        lastError: null,
        providerMessageId: null,
        toMasked: null,
        sentAt: null,
        vars: NOTIFY_VARS,
        createdAt: clock.now(),
        expiresAt: new Date(clock.now().getTime() + OUTBOX_TTL_MS),
      });
    }
  });

  it("is idempotent per key: a repeat writes nothing new and does not throw", async () => {
    const orderId = new ObjectId();
    await enqueue(orderId);
    clock.advance(1000);
    await expect(enqueue(orderId)).resolves.toBeUndefined();
    const docs = await all();
    expect(docs).toHaveLength(2);
    expect(docs.every((d) => d.createdAt.getTime() === clock.now().getTime() - 1000)).toBe(true);
  });

  it("uses the placed and refund keys", async () => {
    const orderId = new ObjectId();
    await enqueue(orderId, { key: { orderId, seq: "placed" } });
    await enqueue(orderId, { key: { orderId, seq: "refund" }, type: "refunded" });
    expect((await all()).map((d) => d.dedupeKey).sort()).toEqual(
      ["placed:email", "placed:sms", "refund:email", "refund:sms"].map(
        (s) => `order:${orderId.toHexString()}:${s}`,
      ),
    );
  });

  it("rolls back with its transaction, and an existing key does not abort one", async () => {
    const client = await getMongoClient();
    const orderId = new ObjectId();
    await expect(
      client.withSession((s) =>
        s.withTransaction(async () => {
          await enqueue(orderId, { session: s });
          throw new Error("order change failed");
        }),
      ),
    ).rejects.toThrow("order change failed");
    expect(await all()).toHaveLength(0);

    await enqueue(orderId);
    const probe = new ObjectId();
    await client.withSession((s) =>
      s.withTransaction(async () => {
        await enqueue(orderId, { session: s });
        await (await getDb()).collection("tx_probe").insertOne({ _id: probe }, { session: s });
      }),
    );
    expect(await (await getDb()).collection("tx_probe").countDocuments({ _id: probe })).toBe(1);
    expect(await all()).toHaveLength(2);
  });

  it("refuses vars outside NotifyVars (an items key) and writes nothing", async () => {
    await expect(
      enqueue(new ObjectId(), {
        vars: { ...NOTIFY_VARS, items: "Sacuwin 100 x2" } as never,
      }),
    ).rejects.toThrow();
    expect(await all()).toHaveLength(0);
  });

  it("stores no phone or email of the user in any field", async () => {
    const { user } = await signedIn({ phone: "+919876543210" });
    await (
      await getDb()
    )
      .collection("users")
      .updateOne({ _id: user._id }, { $set: { email: "asha.rao@example.com" } });
    await enqueue(new ObjectId(), { userId: user._id });
    const strings: string[] = [];
    const walk = (v: unknown): void => {
      if (typeof v === "string") strings.push(v);
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object" && !(v instanceof Date) && !(v instanceof ObjectId)) {
        Object.values(v).forEach(walk);
      }
    };
    (await all()).forEach(walk);
    expect(strings.length).toBeGreaterThan(0);
    for (const s of strings) {
      expect(s).not.toContain("9876543210");
      expect(s.toLowerCase()).not.toContain("asha");
    }
  });
});

describe("claimNext", () => {
  it("claims the oldest due message: sending, attempts 1, a lease", async () => {
    const now = clock.now();
    const newer = await seedNotification(new Date(now.getTime() - 1000));
    const older = await seedNotification(new Date(now.getTime() - 5000));
    const claimed = await claimNext(now);
    expect(claimed?._id).toEqual(older._id);
    expect(claimed).toMatchObject({
      status: "sending",
      attempts: 1,
      leaseUntil: new Date(now.getTime() + SEND_LEASE_MS),
      updatedAt: now,
    });
    expect((await reread(newer._id)).status).toBe("pending");
  });

  it("does not claim a message due later, or one that is not pending", async () => {
    const now = clock.now();
    await seedNotification(now, { nextAttemptAt: new Date(now.getTime() + 1) });
    await seedNotification(now, { status: "sent" });
    await seedNotification(now, { status: "dead" });
    expect(await claimNext(now)).toBeNull();
  });

  it("gives one due message to only one of two parallel claims", async () => {
    await seedNotification(clock.now());
    const results = await Promise.all([claimNext(clock.now()), claimNext(clock.now())]);
    expect(results.filter((r) => r !== null)).toHaveLength(1);
  });
});

describe("settle", () => {
  async function claimed() {
    await seedNotification(clock.now());
    return (await claimNext(clock.now()))!;
  }

  it("records a send", async () => {
    const c = await claimed();
    clock.advance(500);
    expect(
      await settle(
        c._id,
        clock.now(),
        { kind: "sent", providerMessageId: "abc", toMasked: "+91******3210" },
        c.leaseUntil!,
      ),
    ).toBe(true);
    expect(await reread(c._id)).toMatchObject({
      status: "sent",
      providerMessageId: "abc",
      toMasked: "+91******3210",
      sentAt: clock.now(),
      leaseUntil: null,
      lastError: null,
      updatedAt: clock.now(),
    });
  });

  it("returns false on a message that is no longer sending, and changes nothing", async () => {
    const c = await claimed();
    await settle(c._id, clock.now(), { kind: "dead", error: "permanent" }, c.leaseUntil!);
    expect(
      await settle(
        c._id,
        clock.now(),
        { kind: "sent", providerMessageId: "x", toMasked: "x" },
        c.leaseUntil!,
      ),
    ).toBe(false);
    expect(await reread(c._id)).toMatchObject({ status: "dead", lastError: "permanent" });
  });

  it("refuses a stale claim's settle once the message was claimed again", async () => {
    const doc = await seedNotification(clock.now(), { channel: "email" });
    const first = (await claimNext(clock.now()))!;
    clock.advance(SEND_LEASE_MS);
    await recoverExpiredLeases(clock.now());
    const second = (await claimNext(clock.now()))!;
    expect(second._id).toEqual(doc._id);
    const stale = { kind: "retry", error: "retryable", at: clock.now() } as const;
    expect(await settle(first._id, clock.now(), stale, first.leaseUntil!)).toBe(false);
    expect(
      await settle(
        second._id,
        clock.now(),
        { kind: "sent", providerMessageId: "em_1", toMasked: "a***@e***.com" },
        second.leaseUntil!,
      ),
    ).toBe(true);
  });

  it("retries: pending at the given time, lease cleared, error recorded", async () => {
    const c = await claimed();
    const at = new Date(clock.now().getTime() + 60_000);
    expect(
      await settle(c._id, clock.now(), { kind: "retry", error: "retryable", at }, c.leaseUntil!),
    ).toBe(true);
    expect(await reread(c._id)).toMatchObject({
      status: "pending",
      nextAttemptAt: at,
      leaseUntil: null,
      lastError: "retryable",
      attempts: 1,
    });
  });

  it("defers without counting the attempt", async () => {
    const c = await claimed();
    const at = new Date(clock.now().getTime() + 3_600_000);
    expect(await settle(c._id, clock.now(), { kind: "defer", at }, c.leaseUntil!)).toBe(true);
    expect(await reread(c._id)).toMatchObject({
      status: "pending",
      nextAttemptAt: at,
      leaseUntil: null,
      attempts: 0,
      lastError: null,
    });
    const c2 = (await claimNext(at))!;
    await settle(c2._id, at, { kind: "defer", at, error: "mock_in_production" }, c2.leaseUntil!);
    expect(await reread(c._id)).toMatchObject({ attempts: 0, lastError: "mock_in_production" });
  });

  it.each([
    [
      { kind: "skipped", reason: "no_channel" },
      { status: "skipped", lastError: "no_channel" },
    ],
    [
      { kind: "skipped", reason: "no_template" },
      { status: "skipped", lastError: "no_template" },
    ],
    [
      { kind: "dead", error: "stale" },
      { status: "dead", lastError: "stale" },
    ],
    [
      { kind: "dead", error: "outcome_unknown" },
      { status: "dead", lastError: "outcome_unknown" },
    ],
  ] as const)("settles %j", async (outcome, want) => {
    const c = await claimed();
    expect(await settle(c._id, clock.now(), outcome, c.leaseUntil!)).toBe(true);
    expect(await reread(c._id)).toMatchObject({ ...want, leaseUntil: null });
  });

  it.each([
    { kind: "retry", error: "retryable", at: new Date("2026-12-01T06:00:00Z") },
    { kind: "dead", error: "permanent" },
    { kind: "sent", providerMessageId: "late", toMasked: "+91******3210" },
  ] as const)("refuses %j with a stale lease and changes nothing", async (outcome) => {
    await seedNotification(clock.now(), { channel: "email" });
    const first = (await claimNext(clock.now()))!;
    clock.advance(SEND_LEASE_MS);
    await recoverExpiredLeases(clock.now());
    const second = (await claimNext(clock.now()))!;
    const before = await reread(second._id);
    expect(await settle(second._id, clock.now(), outcome, first.leaseUntil!)).toBe(false);
    expect(await reread(second._id)).toEqual(before);
  });
});

describe("recoverExpiredLeases", () => {
  it("kills an expired SMS as outcome_unknown, requeues an expired email, leaves live leases", async () => {
    const now = clock.now();
    const expired = new Date(now.getTime() - 1);
    const sms = await seedNotification(now, {
      status: "sending",
      attempts: 1,
      leaseUntil: expired,
    });
    const email = await seedNotification(now, {
      channel: "email",
      status: "sending",
      attempts: 1,
      leaseUntil: now,
    });
    const live = await seedNotification(now, {
      status: "sending",
      attempts: 1,
      leaseUntil: new Date(now.getTime() + 1),
    });
    expect(await recoverExpiredLeases(now)).toEqual({ resent: 1, lost: 1 });
    expect(await reread(sms._id)).toMatchObject({
      status: "dead",
      lastError: "outcome_unknown",
      leaseUntil: null,
    });
    expect(await reread(email._id)).toMatchObject({
      status: "pending",
      nextAttemptAt: now,
      leaseUntil: null,
      attempts: 1,
    });
    expect(await reread(live._id)).toMatchObject({
      status: "sending",
      leaseUntil: live.leaseUntil,
    });
    expect(await recoverExpiredLeases(now)).toEqual({ resent: 0, lost: 0 });
  });
});

describe("recoverExpiredLeases attempt cap", () => {
  it.each([
    [TOTAL_SENDS - 1, { status: "pending", lastError: null }],
    [TOTAL_SENDS, { status: "dead", lastError: "outcome_unknown" }],
    [TOTAL_SENDS + 1, { status: "dead", lastError: "outcome_unknown" }],
  ] as const)("an expired email with %i attempts becomes %j", async (attempts, want) => {
    const now = clock.now();
    const email = await seedNotification(now, {
      channel: "email",
      status: "sending",
      attempts,
      leaseUntil: now,
    });
    const resent = want.status === "pending" ? 1 : 0;
    expect(await recoverExpiredLeases(now)).toEqual({ resent, lost: 1 - resent });
    expect(await reread(email._id)).toMatchObject({ ...want, leaseUntil: null, attempts });
  });
});

describe("listForOrder", () => {
  it("lists an order's messages oldest first, and no other order's", async () => {
    const orderId = new ObjectId();
    await enqueue(orderId);
    clock.advance(1000);
    await enqueue(orderId, { key: { orderId, seq: 1 }, type: "rx_approved" });
    await enqueue(new ObjectId());
    const list = await listForOrder(orderId);
    expect(list).toHaveLength(4);
    expect(list.map((d) => d.type)).toEqual([
      "order_placed",
      "order_placed",
      "rx_approved",
      "rx_approved",
    ]);
  });
});
