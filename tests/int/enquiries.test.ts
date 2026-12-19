import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/enquiries/bulk/route";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { readOutbox, resetDepsForTests, setDepsForTests } from "@/server/deps";
import { ENQUIRIES_COLLECTION, type EnquiryDoc } from "@/server/enquiries/enquiries";
import { resetEnvForTests } from "@/server/env";
import {
  NOTIFICATIONS_COLLECTION,
  countDeadNotifications,
  requeueNotification,
  type OutboxDoc,
} from "@/server/notifications/outbox";
import { listForStaff } from "@/server/notifications/staff";
import { sendDueNotifications } from "@/server/notifications/send";
import { DEV_ENQUIRY_INBOX } from "@/server/notifications/templates";
import { ENQUIRY_TTL_MS } from "@/server/privacy/inventory";
import { OUTBOX_COLLECTION } from "@/server/providers/outbox";
import type { EmailProvider } from "@/server/providers/types";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { jsonPost } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";

const PATH = "/api/enquiries/bulk";
const NAME = "Asha Verma";
const REQUEST = "We run a clinic in Dwarka.\nWe need 40 packs of <Sacuwin 100> a month.";
const BODY = {
  name: NAME,
  phone: "98765 43210",
  email: "Asha.Verma@Example.com",
  request: REQUEST,
  productSlug: "sacuwin-100",
  website: "",
};
/** Every console line of the file, checked last for personal data. */
const logged: string[] = [];
let clock: ReturnType<typeof installClock>;

beforeAll(async () => {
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
  vi.unstubAllEnvs();
  resetEnvForTests();
  resetDepsForTests();
  clock = installClock("2026-12-17T05:00:00Z");
  await clearCollections(
    ENQUIRIES_COLLECTION,
    NOTIFICATIONS_COLLECTION,
    RATE_LIMITS_COLLECTION,
    OUTBOX_COLLECTION,
  );
});

const post = (body: unknown, opts?: Parameters<typeof jsonPost>[2]) =>
  POST(jsonPost(PATH, body, opts));
const enquiries = async () =>
  (await getDb()).collection<EnquiryDoc>(ENQUIRIES_COLLECTION).find().toArray();
const rows = async (type: string) =>
  (await getDb())
    .collection<OutboxDoc>(NOTIFICATIONS_COLLECTION)
    .find({ type } as never)
    .toArray();
/** The emails to the owner's inbox; `acks` are the ones to the buyer. */
const messages = () => rows("bulk_enquiry");
const acks = () => rows("bulk_enquiry_ack");

describe("POST /api/enquiries/bulk", () => {
  it("stores the enquiry with its TTL and queues one email to the inbox", async () => {
    const res = await post(BODY);
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true });
    const [doc, ...rest] = await enquiries();
    expect(rest).toEqual([]);
    expect(doc).toEqual({
      _id: expect.any(ObjectId),
      kind: "bulk",
      name: NAME,
      phone: "+919876543210",
      email: "asha.verma@example.com",
      request: REQUEST,
      productSlug: "sacuwin-100",
      notified: true,
      rev: 0,
      status: "new",
      createdAt: clock.now(),
      expiresAt: new Date(clock.now().getTime() + ENQUIRY_TTL_MS),
    });
    const [msg, ...more] = await messages();
    expect(more).toEqual([]);
    expect(msg).toMatchObject({
      dedupeKey: `enquiry:${doc!._id.toHexString()}:email`,
      type: "bulk_enquiry",
      channel: "email",
      enquiryId: doc!._id,
      status: "pending",
    });
    // The outbox row holds no personal data: the sender reads the enquiry at send time.
    expect(JSON.stringify(msg)).not.toMatch(/Asha|98765|example\.com|Dwarka/i);
    const [ack, ...otherAcks] = await acks();
    expect(otherAcks).toEqual([]);
    expect(ack).toMatchObject({
      dedupeKey: `enquiry:${doc!._id.toHexString()}:ack`,
      channel: "email",
      enquiryId: doc!._id,
      status: "pending",
    });
    expect(JSON.stringify(ack)).not.toMatch(/Asha|98765|example\.com|Dwarka/i);
  });

  it("leaves productSlug out when the page sent none", async () => {
    expect((await post({ ...BODY, productSlug: undefined })).status).toBe(201);
    expect((await enquiries())[0]).not.toHaveProperty("productSlug");
  });

  it.each([
    ["no Origin", { origin: null }],
    ["a foreign Origin", { origin: "https://evil.example" }],
  ] as const)("refuses %s with 403 and stores nothing", async (_label, opts) => {
    const res = await post(BODY, opts);
    expect(res.status).toBe(403);
    expect(await enquiries()).toEqual([]);
  });

  it.each([
    [{ phone: "12345" }, "invalid_phone"],
    [{ email: "asha..verma@example.com" }, "invalid_email"],
    [{ name: "A" }, "invalid_name"],
    [{ request: "short" }, "invalid_request_text"],
    [{ extra: 1 }, "invalid_request"],
    [{ website: "x".repeat(501) }, "invalid_request"],
  ] as const)(
    "refuses %j with 400 %s, naming the field, and stores nothing",
    async (over, code) => {
      const res = await post({ ...BODY, ...over });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: code });
      expect(await enquiries()).toEqual([]);
    },
  );

  it("answers a filled honeypot like a success but stores and sends nothing", async () => {
    const res = await post({ ...BODY, website: "https://spam.example" });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true });
    expect(await enquiries()).toEqual([]);
    expect(await messages()).toEqual([]);
    expect(await acks()).toEqual([]);
  });

  it("limits each IP to 5 posts an hour, the honeypot's included, with Retry-After", async () => {
    await post({ ...BODY, website: "x" });
    for (let i = 0; i < 4; i++) {
      const body = { ...BODY, phone: `98765 4321${i}`, email: `buyer${i}@example.com` };
      expect((await post(body)).status).toBe(201);
    }
    const res = await post({ ...BODY, phone: "9123456789" });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "rate_limited", retryAfterSec: expect.any(Number) });
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await enquiries()).toHaveLength(4);
    expect((await post(BODY, { ip: "198.51.100.7" })).status).toBe(201);
  });

  it("never refuses a buyer for someone else's posts: one phone and email from many IPs", async () => {
    for (let i = 0; i < 8; i++) {
      expect((await post(BODY, { ip: `198.51.100.${i + 1}` })).status).toBe(201);
    }
    expect(await enquiries()).toHaveLength(8);
  });

  it("past 20 inbox emails an hour, stores the enquiry with notified: false and queues no email", async () => {
    for (let i = 0; i < 21; i++) {
      expect((await post(BODY, { ip: `198.51.100.${i + 1}` })).status).toBe(201);
    }
    const docs = await enquiries();
    expect(docs).toHaveLength(21);
    expect(docs.filter((d) => d.notified)).toHaveLength(20);
    expect(docs.at(-1)!.notified).toBe(false);
    expect(await messages()).toHaveLength(20);
    clock.advance(3_600_000);
    expect((await post(BODY, { ip: "198.51.100.99" })).status).toBe(201);
    expect(await messages()).toHaveLength(21);
  });
});

describe("the enquiry email", () => {
  const sent: Parameters<EmailProvider["send"]>[0][] = [];
  const resend: EmailProvider = {
    kind: "resend",
    send: async (m) => {
      sent.push(m);
      return { providerMessageId: `em_${sent.length}` };
    },
  };
  beforeEach(() => {
    sent.length = 0;
  });

  it("goes to ENQUIRY_INBOX with the enquiry, escaped, and the row keeps only a mask", async () => {
    vi.stubEnv("ENQUIRY_INBOX", "bulk@aarvion.example");
    resetEnvForTests();
    setDepsForTests({ email: resend });
    await post(BODY);
    expect((await sendDueNotifications({ now: clock.now() })).sent).toBe(2);
    const m = sent.find((x) => x.to === "bulk@aarvion.example")!;
    expect(m.to).toBe("bulk@aarvion.example");
    expect(m.subject).toBe("New bulk-order enquiry: sacuwin-100");
    for (const part of [NAME, "+91 98765 43210", "asha.verma@example.com", "sacuwin-100"]) {
      expect(m.text).toContain(part);
      expect(m.html).toContain(part);
    }
    expect(m.text).toContain(REQUEST);
    expect(m.html).toContain("40 packs of &lt;Sacuwin 100&gt; a month.");
    expect(m.html).toContain("Dwarka.<br>We need");
    const [row] = await messages();
    expect(row).toMatchObject({ status: "sent", toMasked: expect.stringContaining("@") });
    expect(row!.toMasked).not.toBe("bulk@aarvion.example");
  });

  it("goes to the dev sink when ENQUIRY_INBOX is unset and email is the mock", async () => {
    await post(BODY);
    expect((await sendDueNotifications({ now: clock.now() })).sent).toBe(2);
    const [m] = await readOutbox(DEV_ENQUIRY_INBOX);
    expect((m!.payload as { text: string }).text).toContain(REQUEST);
  });

  it("is skipped when ENQUIRY_INBOX is unset and email is a real provider", async () => {
    setDepsForTests({ email: resend });
    await post(BODY);
    expect((await sendDueNotifications({ now: clock.now() })).skipped).toBe(1);
    expect(sent.map((x) => x.to)).toEqual(["asha.verma@example.com"]); // the buyer's, not the inbox's
    expect((await messages())[0]).toMatchObject({ status: "skipped", lastError: "no_channel" });
  });

  it("is skipped when the enquiry is gone by the time it is sent", async () => {
    vi.stubEnv("ENQUIRY_INBOX", "bulk@aarvion.example");
    resetEnvForTests();
    setDepsForTests({ email: resend });
    await post(BODY);
    await (await getDb()).collection(ENQUIRIES_COLLECTION).deleteMany({});
    expect((await sendDueNotifications({ now: clock.now() })).skipped).toBe(2);
    expect(sent).toEqual([]);
  });

  it("acknowledges the buyer once, with their first name and nothing else they typed", async () => {
    setDepsForTests({ email: resend });
    await post({ ...BODY, name: "Asha <b>Verma</b>" });
    await sendDueNotifications({ now: clock.now() });
    await sendDueNotifications({ now: new Date(clock.now().getTime() + 3_600_000) });
    const mine = sent.filter((m) => m.to === "asha.verma@example.com");
    expect(mine).toHaveLength(1);
    const { subject, text, html, idempotencyKey } = mine[0]!;
    expect(idempotencyKey).toMatch(/^enquiry:[0-9a-f]{24}:ack$/);
    expect(text).toContain("Hello Asha,");
    for (const out of [subject, text, html]) {
      expect(out).not.toMatch(/Verma|Dwarka|40 packs|sacuwin|98765|asha\.verma/i);
    }
    expect((await acks())[0]).toMatchObject({ status: "sent" });
    expect((await acks())[0]!.toMasked).not.toBe("asha.verma@example.com");
    // The staff list's "Inbox email" column is about the inbox only.
    expect((await enquiries())[0]!.emailOutcome).toBe("not_sent");
  });

  it("sends one address at most one acknowledgement a day, however many IPs post it", async () => {
    for (let i = 0; i < 4; i++) {
      const email = i % 2 ? "ASHA.verma@example.com " : BODY.email;
      expect((await post({ ...BODY, email }, { ip: `198.51.100.${i + 1}` })).status).toBe(201);
    }
    expect(await enquiries()).toHaveLength(4); // the buyer is never refused
    expect(await messages()).toHaveLength(4);
    expect(await acks()).toHaveLength(1);
    const limits = await (await getDb()).collection(RATE_LIMITS_COLLECTION).find().toArray();
    expect(JSON.stringify(limits)).not.toContain("example.com"); // the counter holds a hash
    clock.advance(86_400_000);
    await post(BODY);
    expect(await acks()).toHaveLength(2);
  });

  it("counts name+tag addresses as one mailbox, and still writes to the address given", async () => {
    for (const [i, email] of ["asha+1@example.com", "asha+2@example.com"].entries()) {
      await post({ ...BODY, email }, { ip: `198.51.100.${i + 1}` });
    }
    expect(await acks()).toHaveLength(1);
    setDepsForTests({ email: resend });
    await sendDueNotifications({ now: clock.now() });
    expect(sent.map((m) => m.to)).toEqual(["asha+1@example.com"]);
    // Another person's mailbox is not caught by it.
    await post({ ...BODY, email: "ashok@example.com" }, { ip: "198.51.100.9" });
    expect(await acks()).toHaveLength(2);
  });

  it("queues no acknowledgement past the inbox cap, so at most 20 an hour go out in all", async () => {
    for (let i = 0; i < 22; i++) {
      await post({ ...BODY, email: `b${i}@example.com` }, { ip: `198.51.100.${i + 1}` });
    }
    expect(await acks()).toHaveLength(20);
  });
});

it("keeps a dead enquiry email out of the staff list, the dead count and resends", async () => {
  await post(BODY);
  const col = (await getDb()).collection<OutboxDoc>(NOTIFICATIONS_COLLECTION);
  await col.updateMany({}, { $set: { status: "dead", lastError: "permanent" } });
  const [row] = await messages();
  expect((await listForStaff({ status: "dead", now: clock.now() })).rows).toEqual([]);
  expect(await countDeadNotifications()).toBe(0);
  const res = await requeueNotification({
    id: row!._id,
    confirmUnknownSms: false,
    staff: { actor: { type: "user", userId: new ObjectId(), role: "admin" } },
    now: clock.now(),
  });
  expect(res).toEqual({ ok: false, error: "not_found" });
});

it("never logs a name, phone, email or request text", () => {
  const all = logged.join("\n");
  expect(all).not.toMatch(/Asha|Verma|98765|43210|example\.com|Dwarka|Sacuwin 100/i);
});
