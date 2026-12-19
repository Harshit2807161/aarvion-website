import { Collection, ObjectId } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditEntry } from "@/server/audit";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { CARTS_COLLECTION } from "@/server/cart/carts";
import { CATEGORIES_COLLECTION, PRODUCTS_COLLECTION } from "@/server/catalogue/collections";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { withTransaction } from "@/server/db/transaction";
import { resetDepsForTests, setDepsForTests } from "@/server/deps";
import { resetEnvForTests } from "@/server/env";
import { enqueueOrderNotifications } from "@/server/notifications/enqueue";
import { NOTIFICATIONS_COLLECTION, type NotificationDoc } from "@/server/notifications/outbox";
import { sendDueNotifications } from "@/server/notifications/send";
import { notifyVarsSchema } from "@/server/notifications/rules";
import { cancelOrderByCustomer } from "@/server/orders/customer";
import {
  applyTransition,
  ORDERS_COLLECTION,
  type OrderDoc,
  type OrderStoreEvent,
} from "@/server/orders/orders";
import { capturePayment } from "@/server/orders/payment";
import { placeOrder } from "@/server/orders/place";
import { executeRefund, markRefundProcessed } from "@/server/orders/refunds";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import {
  createFakePayments,
  FAKE_GATEWAY_COLLECTION,
  simulateFakePayment,
} from "@/server/providers/fake-payments";
import type { GatewayRefund, PaymentGateway } from "@/server/providers/types";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import {
  addVerifiedEmail,
  placeInput,
  seedOrder,
  seedShopper,
  type Shopper,
} from "../helpers/orders";

/**
 * Task N9: every order change that notifies enqueues its messages in the change's own
 * transaction, so a message exists if and only if the change committed, once per real change.
 */
const AUDIT = "audit_logs";
const APP_URL = "https://aarvion.test";
const STAFF: AuditEntry["actor"] = { type: "user", userId: new ObjectId(), role: "admin" };
let clock: ReturnType<typeof installClock>;
let fake: PaymentGateway;
let s: Shopper;

beforeAll(async () => {
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  delete process.env.ONLINE_PAYMENTS_PREVIEW;
  vi.unstubAllEnvs();
  resetEnvForTests();
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  vi.stubEnv("APP_URL", APP_URL);
  process.env.ONLINE_PAYMENTS_PREVIEW = "1";
  resetEnvForTests();
  resetDepsForTests();
  clock = installClock("2026-12-01T06:00:00Z");
  fake = createFakePayments();
  installGateway(fake);
  for (const m of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, m).mockImplementation(() => {});
  }
  await clearCollections(
    ...[PRODUCTS_COLLECTION, CATEGORIES_COLLECTION, CARTS_COLLECTION, ORDERS_COLLECTION],
    ...[PRESCRIPTIONS_COLLECTION, USERS_COLLECTION, SESSIONS_COLLECTION, RATE_LIMITS_COLLECTION],
    ...[AUDIT, FAKE_GATEWAY_COLLECTION, NOTIFICATIONS_COLLECTION],
  );
  s = await seedShopper();
  await addVerifiedEmail(s.user._id); // both channels, unless a test says otherwise
});
afterEach(() => vi.restoreAllMocks());

function installGateway(gateway: PaymentGateway, refund = gateway.refund.bind(gateway)): void {
  setDepsForTests({ payments: { ...gateway, refund } });
}

const messages = async (filter: Partial<NotificationDoc> = {}) =>
  (await getDb())
    .collection<NotificationDoc>(NOTIFICATIONS_COLLECTION)
    .find(filter)
    .sort({ dedupeKey: 1 })
    .toArray();
const reread = async (o: OrderDoc) =>
  (await (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION).findOne({ _id: o._id }))!;
const keysOf = (o: OrderDoc, seq: number | string) => [
  `order:${o._id.toHexString()}:${seq}:email`,
  `order:${o._id.toHexString()}:${seq}:sms`,
];

/** A staff transition of the order as stored now. */
async function staff(order: OrderDoc, event: OrderStoreEvent) {
  clock.advance(60_000);
  return applyTransition({
    order: await reread(order),
    event,
    by: "staff",
    actor: STAFF,
    now: clock.now(),
  });
}

async function codOrder(): Promise<OrderDoc> {
  const placed = await placeOrder({ user: s.user, input: await placeInput(s), now: clock.now() });
  if (!placed.ok) throw new Error("not placed");
  return placed.order;
}

async function prepaidOrder(): Promise<OrderDoc> {
  const input = await placeInput(s, { method: "prepaid" });
  const placed = await placeOrder({ user: s.user, input, now: clock.now() });
  if (!placed.ok || placed.order.payment.gatewayOrderId === null) throw new Error("not placed");
  return placed.order;
}

async function paidOrder(): Promise<OrderDoc> {
  const order = await prepaidOrder();
  const { paymentId } = await simulateFakePayment({
    gatewayOrderId: order.payment.gatewayOrderId!,
    outcome: "captured",
  });
  const res = await capturePayment({ order, paymentId, source: "checkout", now: clock.now() });
  if (res !== "placed") throw new Error(`not captured: ${res}`);
  return reread(order);
}

describe("placement and capture", () => {
  it("a COD placement enqueues order_placed per channel under seq 'placed'; a replay adds none", async () => {
    const input = await placeInput(s);
    const first = await placeOrder({ user: s.user, input, now: clock.now() });
    if (!first.ok) throw new Error("not placed");
    const replay = await placeOrder({ user: s.user, input, now: clock.now() });
    expect(replay).toMatchObject({ ok: true, replay: true });

    const docs = await messages();
    expect(docs.map((d) => d.dedupeKey)).toEqual(keysOf(first.order, "placed"));
    expect(docs.every((d) => d.type === "order_placed" && d.status === "pending")).toBe(true);
    expect(docs[0]).toMatchObject({
      userId: s.user._id,
      orderId: first.order._id,
      nextAttemptAt: clock.now(),
      vars: {
        number: first.order.number,
        link: `${APP_URL}/order/${first.order.number}`,
        courier: null,
        awb: null,
        trackingUrl: null,
      },
    });
  });

  it("queues only the channels the account has: a phone-only customer gets no email row (V3 m12)", async () => {
    // A fresh phone-only account: no email on it at all.
    const phoneOnly = await seedShopper();
    const input = await placeInput(phoneOnly);
    const first = await placeOrder({ user: phoneOnly.user, input, now: clock.now() });
    if (!first.ok) throw new Error("not placed");
    const own = (await messages({ userId: phoneOnly.user._id })).map((d) => d.dedupeKey);
    expect(own).toEqual([`order:${first.order._id.toHexString()}:placed:sms`]);
    // A later change for the same customer follows the same rule.
    await staff(first.order, { type: "confirm" });
    const later = await messages({ userId: phoneOnly.user._id, type: "rx_approved" });
    expect(later.map((d) => d.channel)).toEqual(["sms"]);
    // Nothing is left for the sender to skip or report as dead for the missing email.
    await sendDueNotifications({ now: clock.now() });
    const rows = await messages({ userId: phoneOnly.user._id });
    expect(rows.filter((d) => d.status === "dead" || d.status === "skipped")).toEqual([]);
    expect(rows.every((d) => d.channel === "sms")).toBe(true);
  });

  it("queues nothing for an account that has been erased", async () => {
    const order = await codOrder();
    await (await getDb()).collection("users").deleteOne({ _id: s.user._id });
    const before = (await messages()).length;
    expect((await staff(order, { type: "confirm" })).ok).toBe(true);
    expect((await messages()).length).toBe(before);
  });

  it("a prepaid placement sends nothing until capture; three parallel captures enqueue one per channel", async () => {
    const order = await prepaidOrder();
    expect(await messages()).toEqual([]);
    const { paymentId } = await simulateFakePayment({
      gatewayOrderId: order.payment.gatewayOrderId!,
      outcome: "captured",
    });
    const outcomes = await Promise.all(
      (["checkout", "webhook", "reconcile"] as const).map((source) =>
        capturePayment({ order, paymentId, source, now: clock.now() }),
      ),
    );
    expect(outcomes.filter((o) => o === "placed")).toHaveLength(1);
    const docs = await messages();
    expect(docs.map((d) => d.dedupeKey)).toEqual(keysOf(order, 0));
    expect(docs.every((d) => d.type === "order_placed")).toBe(true);
  });

  it("a system cancel of an unpaid pending_payment order sends nothing", async () => {
    const order = await prepaidOrder();
    const res = await applyTransition({
      order,
      event: { type: "cancel", reason: "payment_not_completed" },
      by: "system",
      actor: { type: "system" },
      now: clock.now(),
    });
    expect(res.ok).toBe(true);
    expect(await messages()).toEqual([]);
  });
});

describe("staff and customer transitions", () => {
  it("confirm sends rx_approved; hold sends rx_rejected; a real repeat of hold sends again", async () => {
    const order = await codOrder();
    expect((await staff(order, { type: "hold", reason: "unreadable" })).ok).toBe(true);
    expect((await staff(order, { type: "confirm" })).ok).toBe(true);
    expect((await staff(order, { type: "hold", reason: "expired" })).ok).toBe(true);

    expect((await messages({ type: "rx_rejected" })).map((d) => d.dedupeKey)).toEqual(
      [...keysOf(order, 0), ...keysOf(order, 2)].sort(),
    );
    expect((await messages({ type: "rx_approved" })).map((d) => d.dedupeKey)).toEqual(
      keysOf(order, 1),
    );
  });

  it("confirm of an order that needs no prescription sends nothing", async () => {
    const order = await seedOrder({ userId: s.user._id, rxRequired: false, rxId: null });
    expect((await staff(order, { type: "confirm" })).ok).toBe(true);
    expect(await messages()).toEqual([]);
  });

  it("ship carries courier, AWB and the https tracking link; deliver sends delivered", async () => {
    const order = await codOrder();
    await staff(order, { type: "confirm" });
    await staff(order, { type: "pack" });
    const shipped = await staff(order, {
      type: "ship",
      courier: "Bluedart",
      awb: "AWB12345",
      trackingUrl: "https://track.test/AWB12345",
    });
    expect(shipped.ok).toBe(true);
    const [email, sms] = await messages({ type: "shipped" });
    expect([email!.dedupeKey, sms!.dedupeKey]).toEqual(keysOf(order, 2));
    expect(sms!.vars).toEqual({
      number: order.number,
      link: `${APP_URL}/order/${order.number}`,
      courier: "Bluedart",
      awb: "AWB12345",
      trackingUrl: "https://track.test/AWB12345",
    });

    expect((await staff(order, { type: "deliver" })).ok).toBe(true);
    expect((await messages({ type: "delivered" })).map((d) => d.dedupeKey)).toEqual(
      keysOf(order, 3),
    );
  });

  it("a shipment value NotifyVars refuses is dropped to null, and the ship still commits", async () => {
    const order = await codOrder();
    await staff(order, { type: "confirm" });
    await staff(order, { type: "pack" });
    // Passes the ship event's own schema, but not NotifyVars (userinfo; brackets; a slash).
    const res = await staff(order, {
      type: "ship",
      courier: "Blue Dart (Express)",
      awb: "AWB/123",
      trackingUrl: "https://user@track.test/AWB12345",
    });
    expect(res.ok).toBe(true);
    expect((await reread(order)).status).toBe("shipped");
    const docs = await messages({ type: "shipped" });
    expect(docs).toHaveLength(2);
    expect(docs[0]!.vars).toMatchObject({ courier: null, awb: null, trackingUrl: null });
  });

  it("an http tracking URL already on an order is dropped before NotifyVars", async () => {
    const order = await seedOrder({
      userId: s.user._id,
      status: "shipped",
      shipment: { courier: "Bluedart", awb: "AWB12345", trackingUrl: "http://track.test/AWB1" },
      statusHistory: [{ from: "packed", to: "shipped", at: clock.now(), by: "staff" }],
    });
    await withTransaction((session) =>
      enqueueOrderNotifications({ order, from: "packed", now: clock.now(), session }),
    );
    const [doc] = await messages();
    expect(doc!.vars).toMatchObject({ courier: "Bluedart", awb: "AWB12345", trackingUrl: null });
  });

  it("a customer cancel from placed sends cancelled", async () => {
    const order = await codOrder();
    const res = await cancelOrderByCustomer({
      user: s.user,
      number: order.number,
      body: { reason: "ordered_by_mistake", note: "" },
      now: clock.now(),
    });
    expect(res.ok).toBe(true);
    expect((await messages({ type: "cancelled" })).map((d) => d.dedupeKey)).toEqual(
      keysOf(order, 0),
    );
  });

  it("an enqueue that throws aborts the transition: status unchanged, no audit row", async () => {
    const order = await codOrder();
    const real = Collection.prototype.updateOne;
    vi.spyOn(Collection.prototype, "updateOne").mockImplementation(function (
      this: Collection,
      ...args: Parameters<Collection["updateOne"]>
    ) {
      if (this.collectionName === NOTIFICATIONS_COLLECTION) throw new Error("outbox down");
      return real.apply(this, args);
    } as Collection["updateOne"]);

    await expect(staff(order, { type: "confirm" })).rejects.toThrow("outbox down");
    const after = await reread(order);
    expect(after.status).toBe("placed");
    expect(after.rev).toBe(order.rev);
    const rows = await (await getDb()).collection(AUDIT).find({ action: "order.status" }).toArray();
    expect(rows).toEqual([]);
    expect(await messages({ type: "rx_approved" })).toEqual([]);
  });
});

describe("APP_URL", () => {
  it("an http localhost APP_URL outside production (the e2e server) still enqueues", async () => {
    vi.stubEnv("APP_URL", "http://localhost:3100");
    resetEnvForTests();
    const order = await codOrder();
    expect((await staff(order, { type: "confirm" })).ok).toBe(true);
    const docs = await messages();
    expect(docs.map((d) => d.type).sort()).toEqual([
      "order_placed",
      "order_placed",
      "rx_approved",
      "rx_approved",
    ]);
    expect(docs[0]!.vars.link).toBe(`http://localhost:3100/order/${order.number}`);
  });
});

describe("refunds", () => {
  it("a cancelled paid order refunded at once (processed) sends cancelled, then refunded once", async () => {
    const order = await paidOrder();
    const res = await cancelOrderByCustomer({
      user: s.user,
      number: order.number,
      body: { reason: "ordered_by_mistake", note: "" },
      now: clock.now(),
    });
    expect(res.ok).toBe(true);
    expect((await reread(order)).payment.status).toBe("refunded");
    expect((await messages({ type: "cancelled" })).map((d) => d.dedupeKey)).toEqual(
      keysOf(order, 1),
    );
    expect((await messages({ type: "refunded" })).map((d) => d.dedupeKey)).toEqual(
      keysOf(order, "refund"),
    );
    expect(await executeRefund(order._id, clock.now())).toBe("not_due");
    expect(await messages({ type: "refunded" })).toHaveLength(2);
  });

  it("markRefundProcessed after a requested refund sends refunded once; a repeat adds none", async () => {
    installGateway(fake, async (i): Promise<GatewayRefund> => ({
      ...(await fake.refund(i)),
      status: "pending",
    }));
    const order = await paidOrder();
    await cancelOrderByCustomer({
      user: s.user,
      number: order.number,
      body: { reason: "ordered_by_mistake", note: "" },
      now: clock.now(),
    });
    const requested = await reread(order);
    expect(requested.payment.status).toBe("refund_pending");
    expect(await messages({ type: "refunded" })).toEqual([]);

    const event = {
      paymentId: requested.payment.paymentId!,
      refundId: requested.payment.refund!.id!,
      now: clock.now(),
    };
    expect(await markRefundProcessed(event)).toBe(true);
    expect(await markRefundProcessed(event)).toBe(false);
    expect((await messages({ type: "refunded" })).map((d) => d.dedupeKey)).toEqual(
      keysOf(order, "refund"),
    );
  });
});

it("every enqueued message's vars pass NotifyVars and name no product", async () => {
  const order = await paidOrder();
  await staff(order, { type: "confirm" });
  await staff(order, { type: "pack" });
  await staff(order, { type: "ship", courier: "Bluedart", awb: "AWB12345" });
  await staff(order, { type: "deliver" });
  const docs = await messages();
  expect(new Set(docs.map((d) => d.type))).toEqual(
    new Set(["order_placed", "rx_approved", "shipped", "delivered"]),
  );
  const schema = notifyVarsSchema(APP_URL);
  const names = order.lines.flatMap((l) => Object.values(l).filter((v) => typeof v === "string"));
  for (const d of docs) {
    expect(schema.safeParse(d.vars).success).toBe(true);
    const text = JSON.stringify(d.vars);
    for (const name of names.filter((n) => n.length > 3)) expect(text).not.toContain(name);
  }
});
