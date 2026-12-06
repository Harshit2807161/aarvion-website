import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, maxDuration } from "@/app/api/cron/notify/route";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests } from "@/server/deps";
import { NOTIFICATIONS_COLLECTION, type NotificationDoc } from "@/server/notifications/outbox";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedNotification } from "../helpers/notify";

/** `GET /api/cron/notify` (Task N6): Vercel Cron's Bearer secret, then one sender run. */
let secret: string;

beforeAll(async () => {
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  delete process.env.CRON_SECRET;
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  resetDepsForTests();
  vi.restoreAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  installClock("2026-12-01T05:00:00Z");
  secret = randomBytes(32).toString("hex");
  process.env.CRON_SECRET = secret;
  await clearCollections(NOTIFICATIONS_COLLECTION, "users");
});

const call = (authorization?: string) =>
  GET(
    new Request("http://localhost:3000/api/cron/notify", {
      headers: authorization === undefined ? {} : { authorization },
    }),
  );
const statusOf = async (d: NotificationDoc) =>
  (await (
    await getDb()
  )
    .collection<NotificationDoc>(NOTIFICATIONS_COLLECTION)
    .findOne({ _id: d._id }))!.status;

describe("GET /api/cron/notify", () => {
  it("allows 60 seconds, more than the send budget", () => {
    expect(maxDuration).toBe(60);
  });

  it("runs the sender for the right Bearer secret and answers its counts, uncached", async () => {
    const msg = await seedNotification(new Date("2026-12-01T05:00:00Z")); // its user is gone
    const res = await call(`Bearer ${secret}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      sent: 0,
      skipped: 1,
      retried: 0,
      deferred: 0,
      dead: 0,
      recovered: { resent: 0, lost: 0 },
    });
    expect(await statusOf(msg)).toBe("skipped");
  });

  it.each([
    ["no header", undefined],
    ["a wrong secret", `Bearer ${randomBytes(32).toString("hex")}`],
    ["the secret without Bearer", "SECRET"],
  ])("answers 401 unauthorized to %s and sends nothing", async (_name, header) => {
    const msg = await seedNotification(new Date("2026-12-01T05:00:00Z"));
    const res = await call(header?.replace("SECRET", secret));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
    expect(await statusOf(msg)).toBe("pending");
  });

  it("refuses with 500 server_misconfigured when CRON_SECRET is unset", async () => {
    const msg = await seedNotification(new Date("2026-12-01T05:00:00Z"));
    delete process.env.CRON_SECRET;
    const res = await call("Bearer ");
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "server_misconfigured" });
    expect(await statusOf(msg)).toBe("pending");
  });
});
