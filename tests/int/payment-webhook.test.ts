import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/payments/webhook/route";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { CARTS_COLLECTION } from "@/server/cart/carts";
import { CATEGORIES_COLLECTION, PRODUCTS_COLLECTION } from "@/server/catalogue/collections";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import { applyTransition, ORDERS_COLLECTION, type OrderDoc } from "@/server/orders/orders";
import { placeOrder } from "@/server/orders/place";
import { executeRefund } from "@/server/orders/refunds";
import { WEBHOOK_EVENTS_COLLECTION, type WebhookEventDoc } from "@/server/payments/webhook-events";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import {
  createFakePayments,
  FAKE_GATEWAY_COLLECTION,
  signFakeWebhook,
  simulateFakePayment,
} from "@/server/providers/fake-payments";
import { GatewayError, type GatewayPayment, type PaymentGateway } from "@/server/providers/types";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { placeInput, seedShopper, type Shopper } from "../helpers/orders";

/** `POST /api/payments/webhook` (Task O12): signature, size cap, event dedupe, outcomes. */
const URL = "http://localhost:3000/api/payments/webhook";
const MARKER = "body-marker-7f3a";
const MIN = 60_000;
let clock: ReturnType<typeof installClock>;
let s: Shopper;
let fake: PaymentGateway;
let logs: ReturnType<typeof vi.spyOn>[];

beforeAll(async () => {
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  delete process.env.ONLINE_PAYMENTS_PREVIEW;
  resetEnvForTests();
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  process.env.ONLINE_PAYMENTS_PREVIEW = "1";
  resetEnvForTests();
  resetDepsForTests();
  vi.restoreAllMocks();
  clock = installClock("2026-11-30T06:00:00Z");
  fake = createFakePayments();
  install();
  logs = (["log", "info", "warn", "error"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );
  await clearCollections(
    ...[PRODUCTS_COLLECTION, CATEGORIES_COLLECTION, CARTS_COLLECTION, ORDERS_COLLECTION],
    ...[PRESCRIPTIONS_COLLECTION, USERS_COLLECTION, SESSIONS_COLLECTION, RATE_LIMITS_COLLECTION],
    ...["audit_logs", FAKE_GATEWAY_COLLECTION, WEBHOOK_EVENTS_COLLECTION],
  );
  s = await seedShopper();
});

function install(
  fetchPayment = fake.fetchPayment.bind(fake),
  refund = fake.refund.bind(fake),
): void {
  setDepsForTests({ payments: { ...fake, fetchPayment, refund } });
}

async function prepaidOrder(): Promise<OrderDoc> {
  const input = await placeInput(s, { method: "prepaid" });
  const placed = await placeOrder({ user: s.user, input, now: clock.now() });
  if (!placed.ok || placed.order.payment.gatewayOrderId === null) throw new Error("not placed");
  return placed.order;
}
async function paidPending(): Promise<{ order: OrderDoc; paymentId: string }> {
  const order = await prepaidOrder();
  const { paymentId } = await simulateFakePayment({
    gatewayOrderId: order.payment.gatewayOrderId!,
    outcome: "captured",
  });
  return { order, paymentId };
}
const reread = async (o: OrderDoc) =>
  (await (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION).findOne({ _id: o._id }))!;
const events = async () =>
  (await getDb()).collection<WebhookEventDoc>(WEBHOOK_EVENTS_COLLECTION).find().toArray();

/** Razorpay's event body as text (whitespace kept, as Razorpay signs the bytes it sends). */
const body = (event: string, paymentId: string, orderId: string | null) =>
  JSON.stringify({
    entity: "event",
    event,
    payload: {
      payment: {
        entity: { id: paymentId, order_id: orderId, amount: 1, notes: { m: MARKER } },
      },
    },
  });

/** A webhook delivery: no Origin, no cookie; signed with the fake secret unless overridden. */
function delivery(
  raw: string | Uint8Array,
  opts: { eventId?: string | null; signature?: string | null } = {},
): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  const signature = opts.signature === undefined ? signFakeWebhook(raw as string) : opts.signature;
  if (signature !== null) headers["x-razorpay-signature"] = signature;
  const eventId = opts.eventId === undefined ? "evt_test_1" : opts.eventId;
  if (eventId !== null) headers["x-razorpay-event-id"] = eventId;
  return new Request(URL, { method: "POST", headers, body: raw as BodyInit });
}
const send = async (req: Request) => {
  const res = await POST(req);
  return { status: res.status, json: await res.json() };
};

describe("POST /api/payments/webhook: refusals", () => {
  it("answers 400 bad_signature to a signature over a re-serialised body, storing nothing", async () => {
    const { order, paymentId } = await paidPending();
    const raw = body("payment.captured", paymentId, order.payment.gatewayOrderId);
    const reserialised = JSON.stringify(JSON.parse(raw), null, 2);
    expect(await send(delivery(reserialised, { signature: signFakeWebhook(raw) }))).toEqual({
      status: 400,
      json: { error: "bad_signature" },
    });
    expect(await send(delivery(raw, { signature: null }))).toMatchObject({ status: 400 });
    expect(await send(delivery(raw, { signature: "A".repeat(64) }))).toMatchObject({
      status: 400,
    });
    expect(await events()).toEqual([]);
    expect((await reread(order)).status).toBe("pending_payment");
  });

  it("answers 400 to a body that is not UTF-8, even if signed", async () => {
    const bytes = new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]);
    const sig = signFakeWebhook(Buffer.from(bytes).toString("latin1"));
    expect(await send(delivery(bytes, { signature: sig }))).toMatchObject({ status: 400 });
    expect(await events()).toEqual([]);
  });

  it("answers 413 to a body over 64 KiB before checking anything", async () => {
    const raw = JSON.stringify({ event: "payout.processed", pad: "x".repeat(65 * 1024) });
    expect(await send(delivery(raw))).toEqual({
      status: 413,
      json: { error: "payload_too_large" },
    });
    expect(await events()).toEqual([]);
  });
});

describe("POST /api/payments/webhook: handling", () => {
  it("places the order on payment.captured and stores the event done", async () => {
    const { order, paymentId } = await paidPending();
    const raw = body("payment.captured", paymentId, order.payment.gatewayOrderId);
    expect(await send(delivery(raw))).toEqual({ status: 200, json: { ok: true } });
    expect(await reread(order)).toMatchObject({ status: "placed", payment: { paymentId } });
    expect(await events()).toMatchObject([
      { _id: "evt_test_1", event: "payment.captured", status: "done", processedAt: clock.now() },
    ]);
  });

  it("answers a replay of the same event id as a duplicate, handled once", async () => {
    const { order, paymentId } = await paidPending();
    const raw = body("payment.captured", paymentId, order.payment.gatewayOrderId);
    await send(delivery(raw));
    clock.advance(MIN);
    expect(await send(delivery(raw))).toEqual({
      status: 200,
      json: { ok: true, duplicate: true },
    });
    expect((await reread(order)).statusHistory).toHaveLength(1);
    expect(await events()).toHaveLength(1);
  });

  it("applies payment.captured and order.paid for one payment once", async () => {
    const { order, paymentId } = await paidPending();
    const gw = order.payment.gatewayOrderId;
    const a = await send(delivery(body("payment.captured", paymentId, gw), { eventId: "evt_a" }));
    const b = await send(delivery(body("order.paid", paymentId, gw), { eventId: "evt_b" }));
    expect([a.status, b.status]).toEqual([200, 200]);
    expect((await reread(order)).statusHistory).toHaveLength(1);
    const paid = await (await getDb()).collection("audit_logs").countDocuments({
      action: "payment.paid",
    });
    expect(paid).toBe(1);
    expect((await events()).map((e) => e.status)).toEqual(["done", "done"]);
  });

  it("dedupes on the SHA-256 of the raw body when the event id header is absent or malformed", async () => {
    const { order, paymentId } = await paidPending();
    const raw = body("payment.captured", paymentId, order.payment.gatewayOrderId);
    const hash = createHash("sha256").update(raw).digest("hex");
    expect(await send(delivery(raw, { eventId: null }))).toMatchObject({ status: 200 });
    expect(await send(delivery(raw, { eventId: "bad id!" }))).toEqual({
      status: 200,
      json: { ok: true, duplicate: true },
    });
    expect((await events()).map((e) => e._id)).toEqual([hash]);
  });

  it("stores an unknown event as done and changes nothing else", async () => {
    const raw = JSON.stringify({ event: "payout.processed", payload: { payout: {} } });
    expect(await send(delivery(raw))).toEqual({ status: 200, json: { ok: true } });
    expect(await events()).toMatchObject([{ event: "payout.processed", status: "done" }]);
    expect(await (await getDb()).collection("audit_logs").countDocuments()).toBe(0);
  });

  it("answers 200 to a refund event for a refund that is not ours", async () => {
    const raw = JSON.stringify({
      event: "refund.processed",
      payload: { refund: { entity: { id: "rfnd_unknown", payment_id: "pay_unknown" } } },
    });
    expect(await send(delivery(raw))).toEqual({ status: 200, json: { ok: true } });
    expect(await events()).toMatchObject([{ event: "refund.processed", status: "done" }]);
  });
});

describe("POST /api/payments/webhook: concurrency and failure", () => {
  it("answers 409 to a duplicate delivered while the first is still processing", async () => {
    const { order, paymentId } = await paidPending();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const inFetch = new Promise<void>((r) => (entered = r));
    install(async (id): Promise<GatewayPayment> => {
      entered();
      await gate;
      return fake.fetchPayment(id);
    });
    const raw = body("payment.captured", paymentId, order.payment.gatewayOrderId);
    const first = send(delivery(raw));
    await inFetch;
    expect(await send(delivery(raw))).toEqual({ status: 409, json: { error: "in_progress" } });
    release();
    expect(await first).toEqual({ status: 200, json: { ok: true } });
    expect((await reread(order)).statusHistory).toHaveLength(1);
  });

  it("answers 409 to a claim 1 minute old and takes over one 6 minutes old", async () => {
    const { order, paymentId } = await paidPending();
    const raw = body("payment.captured", paymentId, order.payment.gatewayOrderId);
    const stale = (ago: number): WebhookEventDoc => ({
      _id: "evt_test_1",
      event: "payment.captured",
      status: "processing",
      claimToken: "0".repeat(32),
      claimedAt: new Date(clock.now().getTime() - ago),
      processedAt: null,
      receivedAt: new Date(clock.now().getTime() - ago),
    });
    const col = (await getDb()).collection<WebhookEventDoc>(WEBHOOK_EVENTS_COLLECTION);
    await col.insertOne(stale(MIN));
    expect(await send(delivery(raw))).toMatchObject({ status: 409 });
    expect((await reread(order)).status).toBe("pending_payment");

    await col.replaceOne({ _id: "evt_test_1" }, stale(6 * MIN));
    expect(await send(delivery(raw))).toEqual({ status: 200, json: { ok: true } });
    expect((await reread(order)).status).toBe("placed");
    expect(await events()).toMatchObject([{ status: "done" }]);
  });

  it("answers 500 and marks the event failed when handling throws; the next delivery handles it", async () => {
    const { order, paymentId } = await paidPending();
    const raw = body("payment.captured", paymentId, order.payment.gatewayOrderId);
    install(() => Promise.reject(new GatewayError("unavailable")));
    expect(await send(delivery(raw))).toEqual({ status: 500, json: { error: "internal_error" } });
    expect(await events()).toMatchObject([{ status: "failed" }]);

    install();
    clock.advance(MIN);
    expect(await send(delivery(raw))).toEqual({ status: 200, json: { ok: true } });
    expect((await reread(order)).status).toBe("placed");
    expect(await events()).toMatchObject([{ status: "done" }]);
  });

  it("never logs the body or the signature", async () => {
    const { order, paymentId } = await paidPending();
    const raw = body("payment.captured", paymentId, order.payment.gatewayOrderId);
    const signature = signFakeWebhook(raw);
    install(() => Promise.reject(new GatewayError("unavailable")));
    await send(delivery(raw, { signature }));
    install();
    await send(delivery(raw, { signature }));
    await send(delivery(raw, { signature: "f".repeat(64) }));
    await send(delivery("not json", { signature: signFakeWebhook("not json") }));
    const logged = JSON.stringify(logs.flatMap((l) => l.mock.calls));
    expect(logged.length).toBeGreaterThan(2);
    for (const secret of [MARKER, signature, raw, "not json", "f".repeat(64)]) {
      expect(logged).not.toContain(secret);
    }
  });
});

describe("POST /api/payments/webhook: malformed signed events (review I1, m1, m2)", () => {
  const logged = () => logs.flatMap((l) => l.mock.calls);

  it("stores a signed event with malformed ids as rejected, answers 200 and never retries it", async () => {
    const { order } = await paidPending();
    const raw = body("payment.captured", "pay_$ne", order.payment.gatewayOrderId);
    expect(await send(delivery(raw))).toEqual({ status: 200, json: { ok: true, rejected: true } });
    expect(await events()).toMatchObject([{ _id: "evt_test_1", status: "rejected" }]);
    expect(await reread(order)).toMatchObject({ status: "pending_payment", rev: order.rev });
    expect(logged()).toContainEqual([
      '{"level":"error","event":"webhook event rejected","eventId":"evt_test_1","eventIdKind":"header"}',
    ]);
    expect(JSON.stringify(logged())).not.toContain("pay_$ne");
    clock.advance(10 * MIN);
    expect(await send(delivery(raw))).toEqual({
      status: 200,
      json: { ok: true, duplicate: true },
    });
  });

  it("stores a signed body that is not JSON as rejected under its SHA-256, and answers 200", async () => {
    const raw = "not json";
    const hash = createHash("sha256").update(raw).digest("hex");
    expect(await send(delivery(raw, { eventId: null }))).toEqual({
      status: 200,
      json: { ok: true, rejected: true },
    });
    expect(await events()).toMatchObject([{ _id: hash, event: "unknown", status: "rejected" }]);
    // The body hash is redacted in the log; the line says which kind of id it was.
    expect(logged()).toContainEqual([
      '{"level":"error","event":"webhook event rejected","eventId":"[redacted]","eventIdKind":"hash"}',
    ]);
    expect(JSON.stringify(logged())).not.toContain(hash);
    expect(await send(delivery(raw, { eventId: null }))).toMatchObject({
      json: { ok: true, duplicate: true },
    });
  });

  it("verifies over the exact bytes received, a leading BOM included", async () => {
    const raw = "\uFEFF" + JSON.stringify({ event: "payout.processed" });
    const res = await send(delivery(raw));
    expect(res.json).not.toEqual({ error: "bad_signature" });
    expect(res).toEqual({ status: 200, json: { ok: true, rejected: true } });
    // A BOM-less signature does not verify the BOM-prefixed bytes.
    const other = await send(
      delivery(raw, { eventId: "evt_2", signature: signFakeWebhook(raw.slice(1)) }),
    );
    expect(other).toEqual({ status: 400, json: { error: "bad_signature" } });
  });
});

describe("POST /api/payments/webhook: takeovers and early refund events (review m4)", () => {
  it("takes over a delivery stalled inside its handler; both finish, the order is placed once", async () => {
    const { order, paymentId } = await paidPending();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const inFetch = new Promise<void>((r) => (entered = r));
    let calls = 0;
    install(async (id): Promise<GatewayPayment> => {
      calls += 1;
      if (calls === 1) {
        entered();
        await gate;
      }
      return fake.fetchPayment(id);
    });
    const raw = body("payment.captured", paymentId, order.payment.gatewayOrderId);
    const stalled = send(delivery(raw));
    await inFetch;
    clock.advance(6 * MIN);
    // The second delivery takes the stale claim over and handles the event itself.
    expect(await send(delivery(raw))).toEqual({ status: 200, json: { ok: true } });
    const done = (await events())[0]!;
    expect(done).toMatchObject({ status: "done", processedAt: clock.now() });
    // The stalled delivery wakes up: its capture is `already`, its finish is superseded.
    clock.advance(MIN);
    release();
    expect((await stalled).status).toBe(200);
    expect((await events())[0]).toEqual(done);
    const after = await reread(order);
    expect(after.status).toBe("placed");
    expect(after.statusHistory).toHaveLength(1);
    expect(
      await (await getDb()).collection("audit_logs").countDocuments({ action: "payment.paid" }),
    ).toBe(1);
  });

  it("leaves refund.processed for an unconfirmed refund to the retry, which adopts it by receipt", async () => {
    const { order, paymentId } = await paidPending();
    const gw = order.payment.gatewayOrderId;
    await send(delivery(body("payment.captured", paymentId, gw), { eventId: "evt_cap" }));
    const cancelled = await applyTransition({
      order: await reread(order),
      event: { type: "cancel", reason: "ordered_by_mistake" },
      by: "customer",
      actor: { type: "system" },
      now: clock.now(),
    });
    expect(cancelled.ok).toBe(true);
    // The refund is created at the gateway, but its answer is lost.
    let refundId = "";
    install(undefined, async (i) => {
      refundId = (await fake.refund(i)).refundId;
      throw new GatewayError("unavailable");
    });
    expect(await executeRefund(order._id, clock.now())).toBe("refund_unconfirmed");
    const unconfirmed = await reread(order);
    expect(unconfirmed.payment).toMatchObject({ status: "refund_pending", refund: { id: null } });

    // Razorpay reports the refund processed before we recorded it: not recorded yet, not an error.
    const raw = JSON.stringify({
      event: "refund.processed",
      payload: { refund: { entity: { id: refundId, payment_id: paymentId } } },
    });
    expect(await send(delivery(raw, { eventId: "evt_rfnd" }))).toEqual({
      status: 200,
      json: { ok: true },
    });
    expect((await events()).find((e) => e._id === "evt_rfnd")).toMatchObject({ status: "done" });
    expect(await reread(order)).toEqual(unconfirmed);

    // After the lease, the next attempt adopts the refund by receipt instead of refunding twice.
    install();
    clock.advance(6 * MIN);
    expect(await executeRefund(order._id, clock.now())).toBe("processed");
    const after = await reread(order);
    expect(after.payment).toMatchObject({ status: "refunded", refund: { id: refundId } });
    expect(
      await (await getDb()).collection(FAKE_GATEWAY_COLLECTION).countDocuments({ type: "refund" }),
    ).toBe(1);
  });
});
