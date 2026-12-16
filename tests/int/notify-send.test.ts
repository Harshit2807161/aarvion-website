import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { UserDoc } from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { getDeps, resetDepsForTests, setDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import {
  NOTIFICATIONS_COLLECTION,
  claimNext,
  enqueueNotification,
  type NotificationDoc,
} from "@/server/notifications/outbox";
import { SEND_LEASE_MS, TOTAL_SENDS } from "@/server/notifications/rules";
import { NOTIFY_SEND_BUDGET_MS, sendDueNotifications } from "@/server/notifications/send";
import { mockSms } from "@/server/providers/mock-sms";
import { OUTBOX_COLLECTION } from "@/server/providers/outbox";
import { ProviderError } from "@/server/providers/provider-error";
import type { EmailProvider, SmsProvider } from "@/server/providers/types";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { NOTIFY_VARS, seedNotification } from "../helpers/notify";

/** Every console line of the whole file, checked last for personal data. */
const logged: string[] = [];
const PHONE = "+919876543210";
const EMAIL = "asha.rao@example.com";

type SmsCall = Parameters<SmsProvider["send"]>[0];
type EmailCall = Parameters<EmailProvider["send"]>[0];
let clock: ReturnType<typeof installClock>;
let smsCalls: SmsCall[];
let emailCalls: EmailCall[];
let smsImpl: (m: SmsCall) => Promise<{ providerMessageId: string }>;
let emailImpl: (m: EmailCall) => Promise<{ providerMessageId: string }>;

const sms: SmsProvider = {
  kind: "msg91",
  send: async (m) => {
    smsCalls.push(m);
    return smsImpl(m);
  },
};
const email: EmailProvider = {
  kind: "resend",
  send: async (m) => {
    emailCalls.push(m);
    return emailImpl(m);
  },
};

beforeAll(async () => {
  vi.stubEnv("APP_URL", "https://x.test");
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  resetEnvForTests();
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  resetDepsForTests();
  clock = installClock("2026-12-01T05:00:00Z");
  smsCalls = [];
  emailCalls = [];
  smsImpl = async () => ({ providerMessageId: `sms_${smsCalls.length}` });
  emailImpl = async () => ({ providerMessageId: `em_${emailCalls.length}` });
  setDepsForTests({ sms, email });
  await clearCollections(
    NOTIFICATIONS_COLLECTION,
    "users",
    RATE_LIMITS_COLLECTION,
    OUTBOX_COLLECTION,
  );
});

const col = async () => (await getDb()).collection<NotificationDoc>(NOTIFICATIONS_COLLECTION);
const byChannel = async (channel: "sms" | "email") => (await (await col()).findOne({ channel }))!;
const run = (limit?: number) => sendDueNotifications({ now: clock.now(), limit });

async function seedUser(
  o: { phone?: string | null; email?: string | null; optedIn?: boolean } = {},
): Promise<UserDoc> {
  const now = clock.now();
  const phone = o.phone === undefined ? PHONE : o.phone;
  const mail = o.email === undefined ? EMAIL : o.email;
  const user: UserDoc = {
    _id: new ObjectId(),
    ...(phone ? { phone, phoneVerifiedAt: now } : {}),
    ...(mail ? { email: mail, emailVerifiedAt: now } : {}),
    role: "customer",
    createdAt: now,
    updatedAt: now,
    lastLoginAt: now,
    ...(o.optedIn === undefined
      ? {}
      : {
          consents: {
            channel: "phone",
            termsPrivacy: { version: "v1", at: now },
            adult: { at: now },
            marketing: { optedIn: o.optedIn, at: now },
          },
        }),
  };
  await (await getDb()).collection<UserDoc>("users").insertOne(user);
  return user;
}

function enqueue(userId: ObjectId, orderId = new ObjectId(), seq: number = 0) {
  return enqueueNotification({
    key: { orderId, seq },
    type: "order_placed",
    userId,
    vars: { ...NOTIFY_VARS },
    now: clock.now(),
  });
}

describe("sendDueNotifications", () => {
  it("sends one SMS and one email to a fully verified user, and records both sent", async () => {
    const user = await seedUser();
    await enqueue(user._id);
    const counts = await run();
    expect(counts).toEqual({
      sent: 2,
      skipped: 0,
      retried: 0,
      deferred: 0,
      dead: 0,
      recovered: { resent: 0, lost: 0 },
    });
    expect(smsCalls).toEqual([
      {
        to: PHONE,
        templateId: "order_placed",
        vars: { number: NOTIFY_VARS.number, link: NOTIFY_VARS.link },
      },
    ]);
    const mail = await byChannel("email");
    expect(emailCalls).toHaveLength(1);
    expect(emailCalls[0]).toMatchObject({ to: EMAIL, idempotencyKey: mail.dedupeKey });
    expect(emailCalls[0]!.subject).toContain(NOTIFY_VARS.number);
    expect(await byChannel("sms")).toMatchObject({
      status: "sent",
      toMasked: "+91******3210",
      providerMessageId: "sms_1",
      sentAt: clock.now(),
      attempts: 1,
    });
    expect(mail).toMatchObject({ status: "sent", toMasked: "a***@e***.com" });
  });

  it("skips the SMS of an email-only user with no_channel, and makes no SMS call", async () => {
    const user = await seedUser({ phone: null });
    await enqueue(user._id);
    expect(await run()).toMatchObject({ sent: 1, skipped: 1 });
    expect(smsCalls).toHaveLength(0);
    expect(await byChannel("sms")).toMatchObject({ status: "skipped", lastError: "no_channel" });
  });

  it("logs a skipped no_channel and a rate-limit defer below error level", async () => {
    const before = logged.length;
    const user = await seedUser({ phone: null });
    await enqueue(user._id);
    await run();
    const noChannel = logged.slice(before).filter((l) => l.includes("skipped:no_channel"));
    expect(noChannel).toHaveLength(1);
    expect(noChannel[0]).toContain('"level":"info"');
    const heavy = await seedUser({ email: null });
    for (let i = 0; i < 11; i++) await enqueue(heavy._id, new ObjectId(), 0);
    const mark = logged.length;
    await run();
    const deferred = logged.slice(mark).filter((l) => l.includes("deferred:rate_limited"));
    expect(deferred).toHaveLength(1);
    expect(deferred[0]).toContain('"level":"info"');
    expect(logged.slice(before).some((l) => l.includes('"level":"error"'))).toBe(false);
  });

  it.each(["sms", "email"] as const)(
    "a %s that cannot be rendered is dead permanent, not outcome_unknown, with no provider call",
    async (channel) => {
      const user = await seedUser();
      await seedNotification(clock.now(), {
        userId: user._id,
        channel,
        type: "shipped",
        // SMS needs a courier and AWB; the email needs a link our origin rule accepts.
        vars: { ...NOTIFY_VARS, courier: null, awb: null, link: "javascript:alert(1)" },
      });
      expect(await run()).toMatchObject({ dead: 1 });
      expect(await byChannel(channel)).toMatchObject({ status: "dead", lastError: "permanent" });
      expect(smsCalls).toHaveLength(0);
      expect(emailCalls).toHaveLength(0);
    },
  );

  it("skips both channels of a user that no longer exists", async () => {
    await enqueue(new ObjectId());
    expect(await run()).toMatchObject({ sent: 0, skipped: 2 });
  });

  it("sends to the user's current number, not the one at enqueue time", async () => {
    const user = await seedUser({ email: null });
    await enqueue(user._id);
    await (
      await getDb()
    )
      .collection("users")
      .updateOne({ _id: user._id }, { $set: { phone: "+919812345678" } });
    await run();
    expect(smsCalls.map((c) => c.to)).toEqual(["+919812345678"]);
    expect((await byChannel("sms")).toMasked).toBe("+91******5678");
  });

  it("still sends both transactional messages to a user who opted out of marketing", async () => {
    const user = await seedUser({ optedIn: false });
    await enqueue(user._id);
    expect(await run()).toMatchObject({ sent: 2 });
  });

  describe("provider failures", () => {
    beforeEach(async () => {
      await enqueue((await seedUser({ email: null }))._id);
    });

    it("retries a retryable failure after 1 minute, then dies after TOTAL_SENDS sends", async () => {
      smsImpl = async () => {
        throw new ProviderError("retryable", 503);
      };
      expect(await run()).toMatchObject({ retried: 1, skipped: 1 });
      expect(await byChannel("sms")).toMatchObject({
        status: "pending",
        attempts: 1,
        lastError: "retryable",
        nextAttemptAt: new Date(clock.now().getTime() + 60_000),
      });
      const waits = [60_000, 300_000, 900_000, 3_600_000, 14_400_000];
      for (const [i, wait] of waits.entries()) {
        clock.advance(wait);
        const counts = await run();
        if (i < waits.length - 1) expect(counts).toMatchObject({ retried: 1, dead: 0 });
        else expect(counts).toMatchObject({ retried: 0, dead: 1 });
      }
      expect(smsCalls).toHaveLength(TOTAL_SENDS);
      expect(await byChannel("sms")).toMatchObject({ status: "dead", lastError: "retryable" });
    });

    it("retries a network failure: very likely not sent", async () => {
      smsImpl = async () => {
        throw new ProviderError("retryable", undefined, "network");
      };
      expect(await run()).toMatchObject({ retried: 1 });
      expect((await byChannel("sms")).status).toBe("pending");
    });

    it.each([
      ["a timeout", new ProviderError("retryable", undefined, "timeout")],
      ["a 502", new ProviderError("retryable", 502)],
      ["a 504", new ProviderError("retryable", 504)],
      ["an unknown error", new Error("socket hang up")],
    ])("never resends after %s: dead outcome_unknown", async (_l, err) => {
      smsImpl = async () => {
        throw err;
      };
      expect(await run()).toMatchObject({ dead: 1, retried: 0 });
      expect(await byChannel("sms")).toMatchObject({
        status: "dead",
        lastError: "outcome_unknown",
      });
    });

    it("kills a permanent failure at once", async () => {
      smsImpl = async () => {
        throw new ProviderError("permanent", 400);
      };
      expect(await run()).toMatchObject({ dead: 1 });
      expect(await byChannel("sms")).toMatchObject({ status: "dead", lastError: "permanent" });
    });

    it("skips a template with no id as no_template", async () => {
      smsImpl = async () => {
        throw new ProviderError("permanent", undefined, "no_template");
      };
      expect(await run()).toMatchObject({ skipped: 2 });
      expect(await byChannel("sms")).toMatchObject({ status: "skipped", lastError: "no_template" });
    });
  });

  it("records a Resend idempotency conflict as outcome_unknown, never resent", async () => {
    await enqueue((await seedUser({ phone: null }))._id);
    emailImpl = async () => {
      throw new ProviderError("permanent", 409, "idempotency_conflict");
    };
    expect(await run()).toMatchObject({ dead: 1 });
    expect(await byChannel("email")).toMatchObject({
      status: "dead",
      lastError: "outcome_unknown",
    });
  });

  describe("Review Focus 1: a run that dies after the send", () => {
    it("never sends an SMS twice: the expired lease is dead outcome_unknown", async () => {
      await enqueue((await seedUser({ email: null }))._id);
      await (await col()).updateOne({ channel: "email" }, { $set: { status: "skipped" } });
      const claimed = (await claimNext(clock.now()))!;
      await sms.send({ to: PHONE, templateId: "order_placed", vars: {} }); // the dead run's send
      clock.advance(SEND_LEASE_MS + 1000);
      const counts = await run();
      expect(counts.recovered).toEqual({ resent: 0, lost: 1 });
      expect(smsCalls).toHaveLength(1);
      expect(await (await col()).findOne({ _id: claimed._id })).toMatchObject({
        status: "dead",
        lastError: "outcome_unknown",
      });
    });

    it("resends an email once, with the same idempotency key", async () => {
      await enqueue((await seedUser({ phone: null }))._id);
      await (await col()).updateOne({ channel: "sms" }, { $set: { status: "skipped" } });
      const claimed = (await claimNext(clock.now()))!;
      await email.send({
        to: EMAIL,
        subject: "s",
        html: "h",
        text: "t",
        idempotencyKey: claimed.dedupeKey,
      });
      clock.advance(SEND_LEASE_MS + 1000);
      const counts = await run();
      expect(counts).toMatchObject({ sent: 1, recovered: { resent: 1, lost: 0 } });
      expect(emailCalls.map((c) => c.idempotencyKey)).toEqual([
        claimed.dedupeKey,
        claimed.dedupeKey,
      ]);
    });

    it("sends each of 20 messages once across two parallel runs", async () => {
      for (let i = 0; i < 20; i++) {
        const user = await seedUser({ phone: `+9198765${String(10_000 + i)}`, email: null });
        await enqueue(user._id);
      }
      const [a, b] = await Promise.all([run(), run()]);
      expect(a.sent + b.sent).toBe(20);
      expect(smsCalls).toHaveLength(20);
      expect(new Set(smsCalls.map((c) => c.to)).size).toBe(20);
    });
  });

  it("defers the 11th message to one user and channel within an hour to the window reset", async () => {
    const user = await seedUser({ email: null });
    for (let i = 0; i < 11; i++) await enqueue(user._id, new ObjectId(), 0);
    const counts = await run();
    expect(counts).toMatchObject({ sent: 10, deferred: 1 });
    const deferred = (
      await (await col()).find({ channel: "sms", status: "pending" }).toArray()
    )[0]!;
    expect(deferred).toMatchObject({
      attempts: 0,
      nextAttemptAt: new Date(clock.now().getTime() + 3_600_000),
    });
    expect(smsCalls).toHaveLength(10);
  });

  it("kills a message created 49 hours ago as stale, with no provider call", async () => {
    const user = await seedUser();
    const old = new Date(clock.now().getTime() - 49 * 3_600_000);
    await seedNotification(old, { userId: user._id, nextAttemptAt: clock.now() });
    expect(await run()).toMatchObject({ dead: 1 });
    expect(smsCalls).toHaveLength(0);
    expect(await byChannel("sms")).toMatchObject({ status: "dead", lastError: "stale" });
  });

  it("judges a resent copy by its original's age, not its own fresh createdAt", async () => {
    const user = await seedUser();
    const originCreatedAt = new Date(clock.now().getTime() - 49 * 3_600_000);
    await seedNotification(clock.now(), { userId: user._id, originCreatedAt });
    expect(await run()).toMatchObject({ dead: 1, sent: 0 });
    expect(smsCalls).toHaveLength(0);
    expect(await byChannel("sms")).toMatchObject({ status: "dead", lastError: "stale" });
  });

  it("stops claiming once the run's time budget is spent", async () => {
    const user = await seedUser({ email: null });
    for (let i = 0; i < 3; i++) await enqueue(user._id);
    smsImpl = async () => {
      clock.advance(NOTIFY_SEND_BUDGET_MS);
      return { providerMessageId: "slow" };
    };
    expect(await run()).toMatchObject({ sent: 1 });
    expect(await (await col()).countDocuments({ channel: "sms", status: "pending" })).toBe(2);
  });

  it("claims at most `limit` messages", async () => {
    const user = await seedUser();
    for (let i = 0; i < 3; i++) await enqueue(user._id);
    expect(await run(2)).toMatchObject({ sent: 2 });
    expect(await (await col()).countDocuments({ status: "pending" })).toBe(4);
  });

  it("Review Focus 4: refuses a mock forced in under production, deferring, never sent", async () => {
    getDeps(); // build the container outside production first
    vi.stubEnv("VERCEL_ENV", "production");
    resetEnvForTests();
    try {
      setDepsForTests({ sms: mockSms });
      const user = await seedUser();
      await seedNotification(clock.now(), { userId: user._id });
      const before = logged.length;
      expect(await run()).toMatchObject({ sent: 0, deferred: 1 });
      expect(await byChannel("sms")).toMatchObject({
        status: "pending",
        attempts: 0,
        lastError: "mock_in_production",
        nextAttemptAt: new Date(clock.now().getTime() + 600_000),
      });
      expect(logged.slice(before).join("\n")).toContain("mock_in_production");
      expect(await (await getDb()).collection(OUTBOX_COLLECTION).countDocuments()).toBe(0);
    } finally {
      vi.stubEnv("VERCEL_ENV", "");
      resetEnvForTests();
    }
  });

  it("logs one line per outcome, and never a phone, an email or a body", async () => {
    await enqueue((await seedUser())._id);
    const before = logged.length;
    await run();
    const lines = logged.slice(before);
    expect(lines).toHaveLength(2);
    for (const l of lines)
      expect(l).toMatch(
        /^\{"level":"info","event":"notify","notificationId":"[0-9a-f]{24}","type":"order_placed","channel":"(sms|email)","label":"sent"\}$/,
      );
    // Over the whole file so far:
    const all = logged.join("\n");
    for (const s of [PHONE, "9876543210", EMAIL, "@example.com", NOTIFY_VARS.link]) {
      expect(all).not.toContain(s);
    }
  });
});
