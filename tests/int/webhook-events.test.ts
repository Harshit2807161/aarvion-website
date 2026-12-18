import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import {
  claimEvent,
  finishEvent,
  WEBHOOK_CLAIM_MS,
  WEBHOOK_EVENTS_COLLECTION,
  type WebhookEventDoc,
} from "@/server/payments/webhook-events";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";

/** The webhook's event dedupe store (Task O12): one claim per event id, takeover of a stale one. */
const T0 = new Date("2026-11-30T06:00:00Z");
const at = (ms: number) => new Date(T0.getTime() + ms);
const MIN = 60_000;

beforeAll(async () => {
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  await stopMemoryReplSet();
});
beforeEach(async () => {
  vi.restoreAllMocks();
  await clearCollections(WEBHOOK_EVENTS_COLLECTION);
});

/** The claim's status only. */
const claim = async (id: string, event: string, now: Date) =>
  (await claimEvent(id, event, now)).status;
/** A claim that must succeed, returning its token. */
async function token(id: string, now: Date, event = "payment.captured"): Promise<string> {
  const c = await claimEvent(id, event, now);
  if (c.status !== "claimed") throw new Error(`not claimed: ${c.status}`);
  return c.token;
}

const rows = async () =>
  (await getDb()).collection<WebhookEventDoc>(WEBHOOK_EVENTS_COLLECTION).find().toArray();

describe("claimEvent and finishEvent", () => {
  it("claims a new event once, storing a processing row", async () => {
    const t = await token("evt_1", T0);
    expect(t).toMatch(/^[0-9a-f]{32}$/);
    expect(await rows()).toEqual([
      {
        _id: "evt_1",
        event: "payment.captured",
        status: "processing",
        claimToken: t,
        claimedAt: T0,
        processedAt: null,
        receivedAt: T0,
      },
    ]);
  });

  it("answers in_progress while the claim is younger than 5 minutes", async () => {
    await claim("evt_1", "payment.captured", T0);
    expect(await claim("evt_1", "payment.captured", at(MIN))).toBe("in_progress");
    expect(await claim("evt_1", "payment.captured", at(WEBHOOK_CLAIM_MS))).toBe("in_progress");
    expect((await rows())[0]).toMatchObject({ status: "processing", claimedAt: T0 });
  });

  it("takes over a claim older than 5 minutes with a new token, keeping receivedAt", async () => {
    const first = await token("evt_1", T0);
    const second = await token("evt_1", at(6 * MIN));
    expect(second).not.toBe(first);
    expect((await rows())[0]).toMatchObject({
      status: "processing",
      claimToken: second,
      claimedAt: at(6 * MIN),
      receivedAt: T0,
    });
  });

  it("lets only one of two concurrent takeovers of a stale claim win", async () => {
    await claim("evt_1", "payment.captured", T0);
    const results = await Promise.all([
      claim("evt_1", "payment.captured", at(6 * MIN)),
      claim("evt_1", "payment.captured", at(6 * MIN)),
    ]);
    expect(results.sort()).toEqual(["claimed", "in_progress"]);
  });

  it("lets only one of concurrent first deliveries claim", async () => {
    const results = await Promise.all(
      Array.from({ length: 4 }, () => claim("evt_1", "payment.captured", T0)),
    );
    expect(results.filter((r) => r === "claimed")).toHaveLength(1);
    expect(results.filter((r) => r === "in_progress")).toHaveLength(3);
    expect(await rows()).toHaveLength(1);
  });

  it("answers duplicate once the event is done", async () => {
    const t = await token("evt_1", T0);
    expect(await finishEvent("evt_1", t, "done", at(MIN))).toBe(true);
    expect((await rows())[0]).toMatchObject({ status: "done", processedAt: at(MIN) });
    expect(await claim("evt_1", "payment.captured", at(2 * MIN))).toBe("duplicate");
    expect(await claim("evt_1", "payment.captured", at(60 * MIN))).toBe("duplicate");
  });

  it("answers duplicate for a rejected (malformed) event, never retrying it", async () => {
    const t = await token("evt_1", T0);
    expect(await finishEvent("evt_1", t, "rejected", at(MIN))).toBe(true);
    expect((await rows())[0]).toMatchObject({ status: "rejected", processedAt: at(MIN) });
    expect(await claim("evt_1", "payment.captured", at(2 * MIN))).toBe("duplicate");
    expect(await claim("evt_1", "payment.captured", at(60 * MIN))).toBe("duplicate");
    expect((await rows())[0]).toMatchObject({ status: "rejected", claimToken: t });
  });

  it("re-claims a failed event at once", async () => {
    const t = await token("evt_1", T0);
    await finishEvent("evt_1", t, "failed", at(MIN));
    expect((await rows())[0]).toMatchObject({ status: "failed", processedAt: at(MIN) });
    expect(await claim("evt_1", "payment.captured", at(2 * MIN))).toBe("claimed");
    expect((await rows())[0]).toMatchObject({
      status: "processing",
      claimedAt: at(2 * MIN),
      processedAt: null,
    });
  });

  it("finishes only a processing row, so a repeated finish cannot undo a done one", async () => {
    const t = await token("evt_1", T0);
    await finishEvent("evt_1", t, "done", at(MIN));
    expect(await finishEvent("evt_1", t, "failed", at(2 * MIN))).toBe(false);
    expect((await rows())[0]).toMatchObject({ status: "done", processedAt: at(MIN) });
  });

  it("logs a superseded finish with its eventIdKind, so a redacted body-hash id still says what it is (H16 m5)", async () => {
    const info = vi.spyOn(console, "log").mockImplementation(() => {});
    const hash = "a".repeat(64);
    const t = await token(hash, T0);
    await finishEvent(hash, t, "done", at(MIN), "hash");
    expect(await finishEvent(hash, t, "failed", at(2 * MIN), "hash")).toBe(false);
    const line = info.mock.calls.map((c) => String(c[0])).find((l) => l.includes("superseded"));
    expect(JSON.parse(line!)).toMatchObject({
      event: "webhook event superseded",
      eventIdKind: "hash",
    });
    info.mockRestore();
  });

  it("fences a stalled delivery: its late finish leaves the takeover's result in place", async () => {
    const info = vi.spyOn(console, "log").mockImplementation(() => {});
    // Delivery 1 claims, then stalls past the claim window.
    const stalled = await token("evt_1", T0);
    // Delivery 2 takes over and finishes.
    const taker = await token("evt_1", at(6 * MIN));
    expect(await finishEvent("evt_1", taker, "done", at(7 * MIN))).toBe(true);
    // Delivery 1 wakes up and reports a failure: superseded, nothing changes.
    expect(await finishEvent("evt_1", stalled, "failed", at(8 * MIN))).toBe(false);
    expect((await rows())[0]).toMatchObject({
      status: "done",
      claimToken: taker,
      processedAt: at(7 * MIN),
    });
    // Also while the taker is still processing: the stale token cannot finish its claim.
    const late = await token("evt_2", T0);
    const current = await token("evt_2", at(6 * MIN));
    expect(await finishEvent("evt_2", late, "done", at(7 * MIN))).toBe(false);
    expect((await rows()).find((r) => r._id === "evt_2")).toMatchObject({
      status: "processing",
      claimToken: current,
    });
    // Logged by id (and its kind) only.
    expect(info.mock.calls).toEqual([
      [
        '{"level":"info","event":"webhook event superseded","eventId":"evt_1","eventIdKind":"header"}',
      ],
      [
        '{"level":"info","event":"webhook event superseded","eventId":"evt_2","eventIdKind":"header"}',
      ],
    ]);
  });

  it("keeps rows of different events apart", async () => {
    await claim("evt_1", "payment.captured", T0);
    expect(await claim("evt_2", "order.paid", T0)).toBe("claimed");
    expect(await rows()).toHaveLength(2);
  });
});

describe("webhook_events indexes", () => {
  it("expires rows 90 days after receipt through the receivedAt_ttl index", async () => {
    const indexes = await (await getDb()).collection(WEBHOOK_EVENTS_COLLECTION).indexes();
    expect(indexes.find((i) => i.name === "receivedAt_ttl")).toMatchObject({
      key: { receivedAt: 1 },
      expireAfterSeconds: 7_776_000,
    });
  });
});
