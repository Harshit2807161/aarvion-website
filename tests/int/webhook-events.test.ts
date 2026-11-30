import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
  await clearCollections(WEBHOOK_EVENTS_COLLECTION);
});

const rows = async () =>
  (await getDb()).collection<WebhookEventDoc>(WEBHOOK_EVENTS_COLLECTION).find().toArray();

describe("claimEvent and finishEvent", () => {
  it("claims a new event once, storing a processing row", async () => {
    expect(await claimEvent("evt_1", "payment.captured", T0)).toBe("claimed");
    expect(await rows()).toEqual([
      {
        _id: "evt_1",
        event: "payment.captured",
        status: "processing",
        claimedAt: T0,
        processedAt: null,
        receivedAt: T0,
      },
    ]);
  });

  it("answers in_progress while the claim is younger than 5 minutes", async () => {
    await claimEvent("evt_1", "payment.captured", T0);
    expect(await claimEvent("evt_1", "payment.captured", at(MIN))).toBe("in_progress");
    expect(await claimEvent("evt_1", "payment.captured", at(WEBHOOK_CLAIM_MS))).toBe("in_progress");
    expect((await rows())[0]).toMatchObject({ status: "processing", claimedAt: T0 });
  });

  it("takes over a claim older than 5 minutes, keeping receivedAt", async () => {
    await claimEvent("evt_1", "payment.captured", T0);
    expect(await claimEvent("evt_1", "payment.captured", at(6 * MIN))).toBe("claimed");
    expect((await rows())[0]).toMatchObject({
      status: "processing",
      claimedAt: at(6 * MIN),
      receivedAt: T0,
    });
  });

  it("lets only one of two concurrent takeovers of a stale claim win", async () => {
    await claimEvent("evt_1", "payment.captured", T0);
    const results = await Promise.all([
      claimEvent("evt_1", "payment.captured", at(6 * MIN)),
      claimEvent("evt_1", "payment.captured", at(6 * MIN)),
    ]);
    expect(results.sort()).toEqual(["claimed", "in_progress"]);
  });

  it("lets only one of concurrent first deliveries claim", async () => {
    const results = await Promise.all(
      Array.from({ length: 4 }, () => claimEvent("evt_1", "payment.captured", T0)),
    );
    expect(results.filter((r) => r === "claimed")).toHaveLength(1);
    expect(results.filter((r) => r === "in_progress")).toHaveLength(3);
    expect(await rows()).toHaveLength(1);
  });

  it("answers duplicate once the event is done", async () => {
    await claimEvent("evt_1", "payment.captured", T0);
    await finishEvent("evt_1", "done", at(MIN));
    expect((await rows())[0]).toMatchObject({ status: "done", processedAt: at(MIN) });
    expect(await claimEvent("evt_1", "payment.captured", at(2 * MIN))).toBe("duplicate");
    expect(await claimEvent("evt_1", "payment.captured", at(60 * MIN))).toBe("duplicate");
  });

  it("re-claims a failed event at once", async () => {
    await claimEvent("evt_1", "payment.captured", T0);
    await finishEvent("evt_1", "failed", at(MIN));
    expect((await rows())[0]).toMatchObject({ status: "failed", processedAt: at(MIN) });
    expect(await claimEvent("evt_1", "payment.captured", at(2 * MIN))).toBe("claimed");
    expect((await rows())[0]).toMatchObject({
      status: "processing",
      claimedAt: at(2 * MIN),
      processedAt: null,
    });
  });

  it("finishes only a processing row, so a late finish cannot undo a done one", async () => {
    await claimEvent("evt_1", "payment.captured", T0);
    await finishEvent("evt_1", "done", at(MIN));
    await finishEvent("evt_1", "failed", at(2 * MIN));
    expect((await rows())[0]).toMatchObject({ status: "done", processedAt: at(MIN) });
  });

  it("keeps rows of different events apart", async () => {
    await claimEvent("evt_1", "payment.captured", T0);
    expect(await claimEvent("evt_2", "order.paid", T0)).toBe("claimed");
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
