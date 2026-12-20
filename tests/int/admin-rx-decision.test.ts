import { Collection, ObjectId } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { requireStaff, type StaffContext } from "@/server/admin/guard";
import { getRxForStaff } from "@/server/admin/rx-queue";
import { decideRx, RxDecisionBody } from "@/server/admin/rx-review";
import type { AuditEntry } from "@/server/audit";
import { findUserById, type StaffRole } from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { getDeps, resetDepsForTests, setDepsForTests } from "@/server/deps";
import { NOTIFICATIONS_COLLECTION, type NotificationDoc } from "@/server/notifications/outbox";
import { applyTransition, ORDERS_COLLECTION, type OrderDoc } from "@/server/orders/orders";
import { cancelOrderByCustomer } from "@/server/orders/customer";
import { capturePayment } from "@/server/orders/payment";
import { ensureGatewayOrder, placeOrder } from "@/server/orders/place";
import { PENDING_PAYMENT_TTL_MS } from "@/server/orders/rules";
import { resetEnvForTests } from "@/server/env";
import { reconcile } from "@/server/orders/reconcile";
import { executeRefund } from "@/server/orders/refunds";
import { PRESCRIPTIONS_COLLECTION, type RxDoc } from "@/server/prescriptions/prescriptions";
import {
  createFakePayments,
  FAKE_GATEWAY_COLLECTION,
  simulateFakePayment,
} from "@/server/providers/fake-payments";
import { GatewayError } from "@/server/providers/types";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { placeInput, seedOrder, seedRx, seedShopper } from "../helpers/orders";
import { seedStaff } from "../helpers/staff";

/** `hooks.beforeNumber` runs as a placement takes its number: after its checks, before its transaction. */
const hooks = vi.hoisted(() => ({ beforeNumber: null as null | (() => Promise<void>) }));
vi.mock("@/server/orders/order-number", async (orig) => {
  const real = await orig<typeof import("@/server/orders/order-number")>();
  return {
    ...real,
    nextOrderNumber: async (now: Date) => {
      await hooks.beforeNumber?.();
      return real.nextOrderNumber(now);
    },
  };
});

/** The pharmacist's decision (Task D4): the review, its audit row and the order cascade, in one transaction. */
const AUDIT = "audit_logs";
const SEEDED_PAYABLE = 170_800; // `seedOrder`: Sacuwin 100 x 2
const PATIENT = "Test Patient";
const DOCTOR = "Dr Meera Iyer";
const DOCTOR_REG = "KMC/55555";
let clock: ReturnType<typeof installClock>;

beforeAll(async () => {
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  clock = installClock("2026-11-29T05:00:00Z"); // 10:30 IST on 2026-11-29
  hooks.beforeNumber = null;
  setDepsForTests({ payments: createFakePayments() });
  await clearCollections(
    FAKE_GATEWAY_COLLECTION,
    ORDERS_COLLECTION,
    PRESCRIPTIONS_COLLECTION,
    AUDIT,
    NOTIFICATIONS_COLLECTION,
  );
});
afterEach(() => {
  vi.restoreAllMocks();
});

const approve = (o: Partial<RxDecisionBody & { decision: "approve" }> = {}): RxDecisionBody => ({
  decision: "approve",
  from: "pending",
  doctorName: DOCTOR,
  doctorRegNo: DOCTOR_REG,
  rxDate: "2026-11-20",
  attested: true,
  ...o,
});
const reject = (
  reason: "patient_mismatch" | "unreadable" = "patient_mismatch",
  from: "pending" | "approved" = "pending",
): RxDecisionBody => ({
  decision: "reject",
  from,
  reason,
});

/** A real staff context, as the route's `requireStaff(req, "rx.read")` builds it. */
async function staffCtx(
  role: StaffRole = "pharmacist",
  opts: { regNo?: string | null } = {},
): Promise<StaffContext> {
  const { cookie } = await seedStaff(role, opts);
  return requireStaff(
    new Request("http://localhost/api/admin/prescriptions/x/decision", { headers: { cookie } }),
    "rx.read",
  );
}

const db = async () => getDb();
const order = async (o: OrderDoc) =>
  (await (await db()).collection<OrderDoc>(ORDERS_COLLECTION).findOne({ _id: o._id }))!;
const rx = async (id: ObjectId) =>
  (await (await db()).collection<RxDoc>(PRESCRIPTIONS_COLLECTION).findOne({ _id: id }))!;
const audits = async (action: AuditEntry["action"]) =>
  (await db()).collection<AuditEntry>(AUDIT).find({ action }).toArray();
const outbox = async (o: OrderDoc) =>
  (
    await (
      await db()
    )
      .collection<NotificationDoc>(NOTIFICATIONS_COLLECTION)
      .find({ orderId: o._id })
      .toArray()
  )
    .map((n) => `${n.type}:${n.channel}`)
    .sort();
const outboxCount = async () => (await db()).collection(NOTIFICATIONS_COLLECTION).countDocuments();
const lastReason = (o: OrderDoc) => o.statusHistory.at(-1)?.reason;

let gateway = 0;
/** A captured prepaid payment; each call has its own gateway order (the id is unique). */
const paid = (): OrderDoc["payment"] => {
  gateway += 1;
  return {
    method: "prepaid",
    status: "paid",
    gatewayOrderId: `order_test_${gateway}`,
    paymentId: `pay_test_${gateway}`,
    paidAt: new Date("2026-11-28T05:00:00Z"),
    codCollectedAt: null,
    refund: null,
  };
};

/** A real fake-gateway order for the seeded order's total, with no payment on it. */
async function realUnpaid(): Promise<OrderDoc["payment"]> {
  const { gatewayOrderId } = await getDeps().payments.createOrder({
    amountPaise: SEEDED_PAYABLE,
    receipt: "test",
    notes: {},
  });
  return { ...paid(), gatewayOrderId, status: "pending", paymentId: null, paidAt: null };
}

/** The same, captured at the fake gateway, so it can be refunded. */
async function realPaid(): Promise<OrderDoc["payment"]> {
  const gatewayOrderId = (await realUnpaid()).gatewayOrderId!;
  const { paymentId } = await simulateFakePayment({ gatewayOrderId, outcome: "captured" });
  return { ...paid(), gatewayOrderId, paymentId };
}

async function pendingRx(): Promise<RxDoc> {
  return seedRx(new ObjectId(), { status: "pending", rxDate: null, validUntil: null });
}

describe("RxDecisionBody", () => {
  it("needs the attestation to approve and refuses unknown keys", () => {
    expect(RxDecisionBody.safeParse(approve()).success).toBe(true);
    const noAttest = { ...approve(), attested: undefined };
    expect(RxDecisionBody.safeParse(noAttest).success).toBe(false);
    expect(RxDecisionBody.safeParse({ ...approve(), attested: false }).success).toBe(false);
    expect(RxDecisionBody.safeParse(reject()).success).toBe(true);
    expect(RxDecisionBody.safeParse({ ...reject(), attested: true }).success).toBe(false);
    expect(RxDecisionBody.safeParse({ decision: "revoke", reason: "other" }).success).toBe(false);
    // The rule of `RxRejectInput` survives the extension: "other" needs its note.
    const other = { decision: "reject", from: "pending", reason: "other" };
    expect(RxDecisionBody.safeParse(other).success).toBe(false);
    expect(RxDecisionBody.safeParse({ ...other, note: "Torn page" }).success).toBe(true);
  });
});

describe("approve", () => {
  it("records the pharmacist and confirms every placed or held order in the same transaction", async () => {
    const staff = await staffCtx();
    const r = await pendingRx();
    const cod = await seedOrder({ userId: r.userId, rxId: r._id });
    const held = await seedOrder({
      userId: r.userId,
      rxId: r._id,
      status: "on_hold",
      payment: {
        ...paid(),
        status: "refund_pending",
        refund: { id: null, claimUntil: null, requestedAt: null, processedAt: null },
      },
    });
    // Not on this Rx's cascade: still waiting for payment.
    const unpaid = await seedOrder({
      userId: r.userId,
      rxId: r._id,
      status: "pending_payment",
      payment: { ...paid(), status: "pending", paymentId: null, paidAt: null },
    });

    const res = await decideRx({ rxId: r._id, body: approve(), staff, now: clock.now() });

    expect(res).toEqual({
      ok: true,
      status: "approved",
      revoked: false,
      cascade: {
        moved: expect.arrayContaining([
          { number: cod.number, to: "confirmed" },
          { number: held.number, to: "confirmed" },
        ]),
        untouched: [{ number: unpaid.number, status: "pending_payment", why: "no_edge" }],
      },
    });
    expect(res.ok && res.cascade.moved).toHaveLength(2);
    expect((await order(cod)).status).toBe("confirmed");
    expect(await order(held)).toMatchObject({ status: "confirmed", payment: { status: "paid" } });
    expect((await order(unpaid)).status).toBe("pending_payment");

    const stored = await rx(r._id);
    expect(stored.status).toBe("approved");
    expect(stored.review).toMatchObject({
      kind: "approved",
      by: staff.user._id.toHexString(),
      byName: staff.displayName,
      byRole: "pharmacist",
      pharmacistRegNo: staff.user.staff!.pharmacistRegNo,
      attested: true,
      doctorName: DOCTOR,
      doctorRegNo: DOCTOR_REG,
    });

    const [row, ...more] = await audits("rx.approve");
    expect(more).toEqual([]);
    expect(row).toMatchObject({
      actor: staff.actor,
      target: { type: "prescription", id: r._id.toHexString() },
      meta: { revoked: false, moved: 2, untouched: 1 },
    });
    const statusRows = await audits("order.status");
    expect(statusRows).toHaveLength(2);
    for (const s of statusRows) expect(s.actor).toEqual(staff.actor);

    // R19: one rx_approved message per channel for each moved order, none for the other.
    for (const o of [cod, held]) {
      expect(await outbox(o)).toEqual(["rx_approved:email", "rx_approved:sms"]);
    }
    expect(await outbox(unpaid)).toEqual([]);
  });

  it("lets one of two parallel approvals through; the other is a decision_conflict", async () => {
    const r = await pendingRx();
    const o = await seedOrder({ userId: r.userId, rxId: r._id });
    const [a, b] = [await staffCtx(), await staffCtx()];
    const results = await Promise.all([
      decideRx({ rxId: r._id, body: approve(), staff: a, now: clock.now() }),
      decideRx({ rxId: r._id, body: approve(), staff: b, now: clock.now() }),
    ]);
    expect(results.filter((x) => x.ok)).toHaveLength(1);
    expect(results.filter((x) => !x.ok)).toEqual([{ ok: false, error: "decision_conflict" }]);
    expect(await audits("rx.approve")).toHaveLength(1);
    expect(await audits("order.status")).toHaveLength(1);
    expect(await order(o)).toMatchObject({ status: "confirmed", rev: 1 });
    expect(await outbox(o)).toEqual(["rx_approved:email", "rx_approved:sms"]);
  });

  it("refuses an rxDate in the future and writes nothing", async () => {
    const staff = await staffCtx();
    const r = await pendingRx();
    const o = await seedOrder({ userId: r.userId, rxId: r._id });
    expect(
      await decideRx({
        rxId: r._id,
        body: approve({ rxDate: "2026-11-30" }),
        staff,
        now: clock.now(),
      }),
    ).toEqual({ ok: false, error: "rx_date_in_future" });
    expect((await rx(r._id)).status).toBe("pending");
    expect(await order(o)).toMatchObject({ status: "placed", rev: 0 });
    expect(await (await db()).collection(AUDIT).countDocuments()).toBe(0);
    expect(await outboxCount()).toBe(0);
  });

  it("rolls everything back when the decision's audit row cannot be written", async () => {
    const staff = await staffCtx();
    const r = await pendingRx();
    const o = await seedOrder({ userId: r.userId, rxId: r._id });
    const insertOne = Collection.prototype.insertOne;
    vi.spyOn(Collection.prototype, "insertOne").mockImplementation(async function (
      this: Collection,
      ...args: Parameters<Collection["insertOne"]>
    ) {
      const doc = args[0] as { action?: string };
      if (this.collectionName === AUDIT && doc.action === "rx.approve") {
        throw new Error("audit down");
      }
      return insertOne.apply(this, args);
    });
    await expect(
      decideRx({ rxId: r._id, body: approve(), staff, now: clock.now() }),
    ).rejects.toThrow("audit down");
    vi.restoreAllMocks();
    expect((await rx(r._id)).status).toBe("pending");
    expect(await order(o)).toMatchObject({ status: "placed", rev: 0 });
    expect(await (await db()).collection(AUDIT).countDocuments()).toBe(0);
    // R19: a rolled-back decision leaves no message.
    expect(await outboxCount()).toBe(0);
  });
});

describe("an admin decides (owner, 2026-12-19)", () => {
  it("without a registration number: the name and role are recorded, and no number", async () => {
    const staff = await staffCtx("admin");
    const [a, b] = [await pendingRx(), await pendingRx()];
    const now = clock.now();
    expect((await decideRx({ rxId: a._id, body: approve(), staff, now })).ok).toBe(true);
    expect((await decideRx({ rxId: b._id, body: reject(), staff, now })).ok).toBe(true);
    for (const id of [a._id, b._id]) {
      expect((await rx(id)).review).toMatchObject({
        by: staff.user._id.toHexString(),
        byName: staff.displayName,
        byRole: "admin",
        pharmacistRegNo: null,
      });
    }
    expect((await getRxForStaff(b._id, now))!.review).toMatchObject({
      byName: staff.displayName,
      byRole: "admin",
      pharmacistRegNo: null,
    });
  });
});

describe("reject", () => {
  it("cancels a placed COD order at once, with one message and no refund", async () => {
    const staff = await staffCtx();
    const r = await pendingRx();
    const o = await seedOrder({ userId: r.userId, rxId: r._id });
    const res = await decideRx({
      rxId: r._id,
      body: reject("unreadable"),
      staff,
      now: clock.now(),
    });
    expect(res).toEqual({
      ok: true,
      status: "rejected",
      revoked: false,
      cascade: { moved: [{ number: o.number, to: "cancelled", refund: null }], untouched: [] },
    });
    const ended = await order(o);
    expect(ended).toMatchObject({
      status: "cancelled",
      rev: 1,
      cancel: { reason: "prescription_rejected", note: null, by: "staff" },
      payment: { status: "pending", refund: null },
    });
    expect(lastReason(ended)).toBe("prescription_rejected");
    expect(await outbox(o)).toEqual(["rx_rejected:email", "rx_rejected:sms"]);
    expect((await rx(r._id)).review).toMatchObject({
      kind: "rejected",
      revoked: false,
      byName: staff.displayName,
      byRole: "pharmacist",
      pharmacistRegNo: staff.user.staff!.pharmacistRegNo,
    });
    expect((await audits("rx.reject"))[0]).toMatchObject({
      meta: { revoked: false, reason: "unreadable", moved: 1, untouched: 0 },
    });
  });

  it("refunds each paid order on the Rx in full once, one of them held by hand, and repeats nothing", async () => {
    const staff = await staffCtx("admin");
    const r = await pendingRx();
    const placed = await seedOrder({ userId: r.userId, rxId: r._id, payment: await realPaid() });
    const held = await seedOrder({
      userId: r.userId,
      rxId: r._id,
      status: "on_hold",
      payment: {
        ...(await realPaid()),
        status: "refund_pending",
        refund: { id: null, claimUntil: null, requestedAt: null, processedAt: null },
      },
    });
    const refund = vi.spyOn(getDeps().payments, "refund");
    const res = await decideRx({ rxId: r._id, body: reject(), staff, now: clock.now() });
    expect(res.ok && res.cascade).toEqual({
      moved: [placed, held].map((o) => ({
        number: o.number,
        to: "cancelled",
        refund: "processed",
      })),
      untouched: [],
    });
    for (const o of [placed, held]) {
      expect(await order(o)).toMatchObject({
        status: "cancelled",
        payment: { status: "refunded" },
      });
      expect(await outbox(o)).toEqual([
        "refunded:email",
        "refunded:sms",
        "rx_rejected:email",
        "rx_rejected:sms",
      ]);
    }
    expect(refund.mock.calls.map(([c]) => [c.paymentId, c.amountPaise]).sort()).toEqual(
      [placed, held].map((o) => [o.payment.paymentId, o.totals.payablePaise]).sort(),
    );
    // A second decision, and the cron, move no more money.
    expect(await decideRx({ rxId: r._id, body: reject(), staff, now: clock.now() })).toEqual({
      ok: false,
      error: "decision_conflict",
    });
    for (const o of [placed, held]) {
      expect(await executeRefund(o._id, clock.now())).toBe("not_due");
    }
    expect(refund).toHaveBeenCalledTimes(2);
  });

  it("keeps the cancel when the refund fails, and the cron finishes it", async () => {
    const staff = await staffCtx();
    const r = await pendingRx();
    const o = await seedOrder({ userId: r.userId, rxId: r._id, payment: await realPaid() });
    const down = vi
      .spyOn(getDeps().payments, "fetchPayment")
      .mockRejectedValue(new GatewayError("unavailable"));
    const res = await decideRx({ rxId: r._id, body: reject(), staff, now: clock.now() });
    expect(res.ok && res.cascade.moved).toEqual([
      { number: o.number, to: "cancelled", refund: "failed" },
    ]);
    expect(await order(o)).toMatchObject({
      status: "cancelled",
      payment: { status: "refund_pending" },
    });
    down.mockRestore();
    expect((await reconcile(clock.now())).refunded).toBe(1);
    expect((await order(o)).payment.status).toBe("refunded");
  });

  it("revoking holds confirmed and packed orders, flags the paid one, cancels a waiting one, and leaves a shipped one", async () => {
    const staff = await staffCtx();
    const r = await seedRx(new ObjectId());
    const a = await seedOrder({
      userId: r.userId,
      rxId: r._id,
      status: "confirmed",
      payment: paid(),
    });
    const b = await seedOrder({ userId: r.userId, rxId: r._id, status: "packed" });
    const c = await seedOrder({
      userId: r.userId,
      rxId: r._id,
      status: "shipped",
      shipment: { courier: "Delhivery", awb: "77432209187", trackingUrl: null },
    });
    const d = await seedOrder({ userId: r.userId, rxId: r._id });

    const res = await decideRx({
      rxId: r._id,
      body: reject("patient_mismatch", "approved"),
      staff,
      now: clock.now(),
    });

    expect(res).toMatchObject({ ok: true, status: "rejected", revoked: true });
    expect(res.ok && res.cascade.moved).toEqual(
      expect.arrayContaining([
        { number: a.number, to: "on_hold" },
        { number: b.number, to: "on_hold" },
        { number: d.number, to: "cancelled", refund: null },
      ]),
    );
    expect(await order(d)).toMatchObject({ status: "cancelled" });
    expect(res.ok && res.cascade.untouched).toEqual([
      { number: c.number, status: "shipped", why: "no_edge" },
    ]);
    const heldA = await order(a);
    const heldB = await order(b);
    expect(heldA).toMatchObject({
      status: "on_hold",
      rev: a.rev + 1,
      payment: { status: "refund_pending" },
    });
    expect(heldB).toMatchObject({
      status: "on_hold",
      rev: b.rev + 1,
      payment: { status: "pending" },
    });
    expect(lastReason(heldA)).toBe("rx_revoked");
    expect(lastReason(heldB)).toBe("rx_revoked");
    expect(await order(c)).toMatchObject({ status: "shipped", rev: c.rev });

    const stored = await rx(r._id);
    expect(stored).toMatchObject({ status: "rejected", review: { revoked: true } });
    // Kept for the record.
    expect(stored.rxDate).toEqual(r.rxDate);

    expect((await audits("rx.reject"))[0]).toMatchObject({
      actor: staff.actor,
      meta: { revoked: true, reason: "patient_mismatch", moved: 3, untouched: 1 },
    });
    for (const o of [a, b]) {
      expect(await outbox(o)).toEqual(["on_hold:email", "on_hold:sms"]);
    }
    expect(await outbox(c)).toEqual([]);
  });
});

describe("the expected status (ruling R5 refinement)", () => {
  it("needs `from`", () => {
    const { from: _from, ...noFrom } = approve() as RxDecisionBody & { from: string };
    expect(RxDecisionBody.safeParse(noFrom).success).toBe(false);
    expect(RxDecisionBody.safeParse({ ...reject(), from: "rejected" }).success).toBe(false);
  });

  it("refuses a reject from an old tab after an approval: decision_conflict, nothing held or written", async () => {
    const staff = await staffCtx();
    const r = await pendingRx();
    const o = await seedOrder({ userId: r.userId, rxId: r._id });
    expect((await decideRx({ rxId: r._id, body: approve(), staff, now: clock.now() })).ok).toBe(
      true,
    );
    const audit = await (await db()).collection(AUDIT).countDocuments();
    const stale = await decideRx({ rxId: r._id, body: reject(), staff, now: clock.now() });
    expect(stale).toEqual({ ok: false, error: "decision_conflict" });
    expect(await rx(r._id)).toMatchObject({ status: "approved" });
    expect(await order(o)).toMatchObject({ status: "confirmed", rev: 1 });
    expect(await (await db()).collection(AUDIT).countDocuments()).toBe(audit);
    // The same pharmacist who now sees "approved" can revoke on purpose.
    const revoke = await decideRx({
      rxId: r._id,
      body: reject("unreadable", "approved"),
      staff,
      now: clock.now(),
    });
    expect(revoke).toMatchObject({ ok: true, revoked: true });
    expect(await order(o)).toMatchObject({ status: "on_hold" });
  });

  it("lets only one of two pharmacists racing approve against reject decide", async () => {
    const [a, b] = [await staffCtx(), await staffCtx()];
    for (let i = 0; i < 10; i++) {
      const r = await pendingRx();
      const o = await seedOrder({ userId: r.userId, rxId: r._id });
      const [x, y] = await Promise.all([
        decideRx({ rxId: r._id, body: approve(), staff: a, now: clock.now() }),
        decideRx({ rxId: r._id, body: reject(), staff: b, now: clock.now() }),
      ]);
      expect([x.ok, y.ok].sort()).toEqual([false, true]);
      expect([x, y].find((z) => !z.ok)).toEqual({ ok: false, error: "decision_conflict" });
      const approved = x.ok;
      expect(await rx(r._id)).toMatchObject({ status: approved ? "approved" : "rejected" });
      expect(await order(o)).toMatchObject({ status: approved ? "confirmed" : "cancelled" });
    }
  });
});

describe("refusals", () => {
  it("answers not_found, decision_conflict and pharmacist_reg_required without writing", async () => {
    const staff = await staffCtx();
    const now = clock.now();
    expect(await decideRx({ rxId: new ObjectId(), body: reject(), staff, now })).toEqual({
      ok: false,
      error: "not_found",
    });

    // R5 refinement: a status other than the body's `from` is a decision_conflict (409).
    const approved = await seedRx(new ObjectId());
    expect(await decideRx({ rxId: approved._id, body: approve(), staff, now })).toEqual({
      ok: false,
      error: "decision_conflict",
    });
    const rejected = await seedRx(new ObjectId(), { status: "rejected" });
    expect(await decideRx({ rxId: rejected._id, body: reject(), staff, now })).toEqual({
      ok: false,
      error: "decision_conflict",
    });

    // R5: the route lets pharmacists in on rx.read; deciding needs their registration number.
    const r = await pendingRx();
    const nobody = await staffCtx("pharmacist", { regNo: null });
    expect(await decideRx({ rxId: r._id, body: reject(), staff: nobody, now })).toEqual({
      ok: false,
      error: "pharmacist_reg_required",
    });
    expect((await rx(r._id)).status).toBe("pending");
    expect(await (await db()).collection(AUDIT).countDocuments()).toBe(0);
  });
});

describe("Review Focus 1: a decision racing an order action", () => {
  const ROUNDS = 20;
  /** Head starts in ms, so both commit orders occur (unstaggered, the order action always won). */
  const LADDER = [0, 3, 8, 25, 80];
  /** Round `i` delays the action on even rounds and the decision on odd ones, up the ladder. */
  const stagger = <T>(i: number, side: "decision" | "action", run: () => Promise<T>) => {
    const ms =
      (side === "action") === (i % 2 === 0) ? LADDER[Math.floor(i / 2) % LADDER.length]! : 0;
    return new Promise((r) => setTimeout(r, ms)).then(run);
  };
  /** Runs one round and returns both results. */
  const race = <A>(i: number, rxId: ObjectId, staff: StaffContext, act: () => Promise<A>) =>
    Promise.all([
      stagger(i, "decision", () =>
        decideRx({ rxId, body: reject("patient_mismatch", "approved"), staff, now: clock.now() }),
      ),
      stagger(i, "action", act),
    ]);
  const OPS: AuditEntry["actor"] = { type: "user", userId: new ObjectId(), role: "operations" };
  const act = (o: OrderDoc, event: Parameters<typeof applyTransition>[0]["event"]) =>
    applyTransition({ order: o, event, by: "staff", actor: OPS, now: clock.now() });

  it("a revocation racing confirm never leaves a confirmed order on a rejected Rx", async () => {
    const staff = await staffCtx();
    const seen = { actionFirst: 0, decisionFirst: 0 };
    for (let i = 0; i < ROUNDS; i++) {
      const r = await seedRx(new ObjectId());
      const o = await seedOrder({ userId: r.userId, rxId: r._id });
      const [decided, confirmed] = await race(i, r._id, staff, () => act(o, { type: "confirm" }));
      expect(decided).toMatchObject({ ok: true, status: "rejected", revoked: true });
      const after = await order(o);
      const viaConfirmed = after.statusHistory.some((h) => h.to === "confirmed");
      // Confirmed first: held like any confirmed order. Still waiting: cancelled.
      expect(after.status).toBe(viaConfirmed ? "on_hold" : "cancelled");
      expect(lastReason(after)).toBe(viaConfirmed ? "rx_revoked" : "prescription_rejected");
      expect(confirmed.ok).toBe(viaConfirmed);
      if (!confirmed.ok) expect(confirmed.error).toBe("rx_not_valid");
      seen[viaConfirmed ? "actionFirst" : "decisionFirst"] += 1;
    }
    expect(seen.actionFirst).toBeGreaterThan(0);
    expect(seen.decisionFirst).toBeGreaterThan(0);
  }, 60_000);

  it("a revocation racing pack never leaves a packed or confirmed order on a rejected Rx", async () => {
    const staff = await staffCtx();
    const seen = { actionFirst: 0, decisionFirst: 0 };
    for (let i = 0; i < ROUNDS; i++) {
      const r = await seedRx(new ObjectId());
      const o = await seedOrder({ userId: r.userId, rxId: r._id, status: "confirmed" });
      const [decided, packed] = await race(i, r._id, staff, () => act(o, { type: "pack" }));
      expect(decided).toMatchObject({ ok: true, status: "rejected", revoked: true });
      const after = await order(o);
      expect((await rx(r._id)).status).toBe("rejected");
      // Either the pack committed first and the cascade then held the packed order, or the
      // decision committed first and the pack was refused.
      expect(after.status).toBe("on_hold");
      expect(after.statusHistory.at(-1)).toMatchObject({ to: "on_hold", reason: "rx_revoked" });
      const viaPacked = after.statusHistory.some((h) => h.to === "packed");
      expect(packed.ok).toBe(viaPacked);
      expect(after.rev).toBe(viaPacked ? 2 : 1);
      seen[viaPacked ? "actionFirst" : "decisionFirst"] += 1;
    }
    expect(seen.actionFirst).toBeGreaterThan(0);
    expect(seen.decisionFirst).toBeGreaterThan(0);
  }, 60_000);

  it("a revocation racing ship leaves a shipped order only when the ship committed first", async () => {
    const staff = await staffCtx();
    const seen = { actionFirst: 0, decisionFirst: 0 };
    for (let i = 0; i < ROUNDS; i++) {
      const r = await seedRx(new ObjectId());
      const o = await seedOrder({ userId: r.userId, rxId: r._id, status: "packed" });
      const [decided, shipped] = await race(i, r._id, staff, () =>
        act(o, { type: "ship", courier: "Delhivery", awb: "77432209187" }),
      );
      if (!decided.ok) throw new Error(decided.error);
      const after = await order(o);
      if (after.status === "shipped") {
        // The ship won: the decision's run that committed saw it shipped (no edge to hold), and
        // the ship's Rx lock read the Rx still approved.
        expect(shipped.ok).toBe(true);
        expect(decided.cascade.untouched).toEqual([
          { number: o.number, status: "shipped", why: "no_edge" },
        ]);
        seen.actionFirst += 1;
      } else {
        expect(after.status).toBe("on_hold");
        expect(shipped.ok).toBe(false);
        expect(decided.cascade.moved).toEqual([{ number: o.number, to: "on_hold" }]);
        expect(lastReason(after)).toBe("rx_revoked");
        seen.decisionFirst += 1;
      }
    }
    expect(seen.actionFirst).toBeGreaterThan(0);
    expect(seen.decisionFirst).toBeGreaterThan(0);
  }, 60_000);
});

describe("an order that goes live after the rejection (review I1)", () => {
  /** A prepaid order waiting for its payment on a pending Rx (usable at placement). */
  async function unpaidOnPendingRx() {
    const r = await pendingRx();
    const o = await seedOrder({
      userId: r.userId,
      rxId: r._id,
      status: "pending_payment",
      payment: await realUnpaid(),
    });
    return { r, o };
  }
  const payAtGateway = (o: OrderDoc) =>
    simulateFakePayment({ gatewayOrderId: o.payment.gatewayOrderId!, outcome: "captured" });

  it("cancels an unpaid online order, and refunds a payment that lands afterwards", async () => {
    const staff = await staffCtx();
    const { r, o } = await unpaidOnPendingRx();
    const res = await decideRx({ rxId: r._id, body: reject(), staff, now: clock.now() });
    expect(res.ok && res.cascade.moved).toEqual([
      { number: o.number, to: "cancelled", refund: "unpaid" },
    ]);
    const { paymentId } = await payAtGateway(o);
    const late = { order: o, paymentId, source: "webhook" as const, now: clock.now() };
    expect(await capturePayment(late)).toBe("refunding");
    expect(await capturePayment(late)).toBe("already");
    expect(await order(o)).toMatchObject({
      status: "cancelled",
      payment: { status: "refunded", paymentId },
    });
    expect(await outbox(o)).toEqual([
      "refunded:email",
      "refunded:sms",
      "rx_rejected:email",
      "rx_rejected:sms",
    ]);
  });

  describe("an unpaid order whose payment checks are blocked", () => {
    const blocked = async () => {
      const { r, o } = await unpaidOnPendingRx();
      await (
        await db()
      )
        .collection<OrderDoc>(ORDERS_COLLECTION)
        .updateOne({ _id: o._id }, { $set: { "payment.checkBlocked": true } });
      return { r, o };
    };

    it("is cancelled when the gateway shows no payment", async () => {
      const { r, o } = await blocked();
      const staff = await staffCtx();
      const res = await decideRx({ rxId: r._id, body: reject(), staff, now: clock.now() });
      expect(res.ok && res.cascade.moved).toHaveLength(1);
      expect((await order(o)).status).toBe("cancelled");
    });

    it("is cancelled and refunded when the gateway holds its payment", async () => {
      const { r, o } = await blocked();
      await payAtGateway(o);
      const staff = await staffCtx();
      const res = await decideRx({ rxId: r._id, body: reject(), staff, now: clock.now() });
      expect(res.ok && res.cascade.moved).toEqual([
        { number: o.number, to: "cancelled", refund: "processed" },
      ]);
      expect((await order(o)).payment.status).toBe("refunded");
    });

    it("is left for staff when its payment does not match: never said to be refunded", async () => {
      const { r, o } = await blocked();
      await simulateFakePayment({
        gatewayOrderId: o.payment.gatewayOrderId!,
        outcome: "captured",
        amountPaise: 100,
      });
      const staff = await staffCtx();
      const res = await decideRx({ rxId: r._id, body: reject(), staff, now: clock.now() });
      expect(res.ok && res.cascade.untouched).toEqual([
        { number: o.number, status: "pending_payment", why: "payment_mismatch" },
      ]);
      expect(await audits("payment.mismatch")).toHaveLength(1);
      expect((await order(o)).payment.status).toBe("pending");
    });

    it("is never cancelled blind: left, then cancelled and refunded once its payment is found", async () => {
      const { r, o } = await blocked();
      const { paymentId } = await payAtGateway(o);
      const down = vi
        .spyOn(getDeps().payments, "fetchOrderPayments")
        .mockRejectedValue(new GatewayError("unavailable"));
      const staff = await staffCtx();
      const res = await decideRx({ rxId: r._id, body: reject(), staff, now: clock.now() });
      expect(res.ok && res.cascade.untouched).toEqual([
        { number: o.number, status: "pending_payment", why: "payment_unchecked" },
      ]);
      down.mockRestore();
      expect(
        await capturePayment({ order: o, paymentId, source: "reconcile", now: clock.now() }),
      ).toBe("refunding");
      expect(await order(o)).toMatchObject({
        status: "cancelled",
        cancel: { reason: "prescription_rejected", by: "system" },
        payment: { status: "refunded" },
      });
    });
  });

  it("asks the gateway about any unpaid order: a lost webhook's payment is refunded, an outage leaves it to the cron", async () => {
    const staff = await staffCtx();
    const lost = await unpaidOnPendingRx();
    await payAtGateway(lost.o);
    const now = clock.now();
    const found = await decideRx({ rxId: lost.r._id, body: reject(), staff, now });
    expect(found.ok && found.cascade.moved).toEqual([
      { number: lost.o.number, to: "cancelled", refund: "processed" },
    ]);

    const { r, o } = await unpaidOnPendingRx();
    const down = vi
      .spyOn(getDeps().payments, "fetchOrderPayments")
      .mockRejectedValue(new GatewayError("unavailable"));
    const left = await decideRx({ rxId: r._id, body: reject(), staff, now });
    expect(left.ok && left.cascade.untouched).toEqual([
      { number: o.number, status: "pending_payment", why: "payment_unchecked" },
    ]);
    down.mockRestore();
    // It cannot be paid for any more, and the cron ends it and tells the customer.
    expect(await ensureGatewayOrder(await order(o), now)).toEqual({
      ok: false,
      error: "not_payable",
    });
    clock.advance(PENDING_PAYMENT_TTL_MS);
    expect((await reconcile(clock.now())).expired).toBe(1);
    expect(await order(o)).toMatchObject({
      status: "cancelled",
      cancel: { reason: "prescription_rejected", by: "system" },
    });
    expect(await outbox(o)).toEqual(["rx_rejected:email", "rx_rejected:sms"]);
  });

  it("a rejection racing the customer's cancel cancels and refunds once, whoever wins", async () => {
    const staff = await staffCtx();
    const seen = { customer: 0, staff: 0 };
    const refund = vi.spyOn(getDeps().payments, "refund");
    for (let i = 0; i < 20; i++) {
      const r = await pendingRx();
      const o = await seedOrder({ userId: r.userId, rxId: r._id, payment: await realPaid() });
      const user = (await findUserById(r.userId))!;
      const wait = (on: boolean) =>
        new Promise((ok) => setTimeout(ok, on ? [0, 1, 3, 8, 25][Math.floor(i / 2) % 5]! : 0));
      const [decided, cancelled] = await Promise.all([
        wait(i % 2 === 1).then(() =>
          decideRx({ rxId: r._id, body: reject(), staff, now: clock.now() }),
        ),
        wait(i % 2 === 0).then(() =>
          cancelOrderByCustomer({
            user,
            number: o.number,
            body: { reason: "ordered_by_mistake" },
            now: clock.now(),
          }),
        ),
      ]);
      expect(decided.ok).toBe(true);
      expect(cancelled.ok).toBe(true); // never "already being packed"
      const after = await order(o);
      expect(after).toMatchObject({ status: "cancelled", payment: { status: "refunded" } });
      expect(after.statusHistory).toHaveLength(1);
      const by = after.cancel!.by as "customer" | "staff";
      expect(await outbox(o)).toContain(by === "staff" ? "rx_rejected:sms" : "cancelled:sms");
      expect(await outbox(o)).toHaveLength(4); // one cancel message and one refund message a channel
      seen[by] += 1;
    }
    expect(refund).toHaveBeenCalledTimes(20);
    expect(seen.customer).toBeGreaterThan(0);
    expect(seen.staff).toBeGreaterThan(0);
  }, 60_000);

  it("a rejection racing a capture never leaves the paid order placed", async () => {
    const staff = await staffCtx();
    const seen = { captureFirst: 0, decisionFirst: 0 };
    for (let i = 0; i < 20; i++) {
      const { r, o } = await unpaidOnPendingRx();
      const delay = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
      const head = [0, 1, 3, 8, 25][Math.floor(i / 2) % 5]!;
      const [decided, captured] = await Promise.all([
        delay(i % 2 === 1 ? head : 0).then(() =>
          decideRx({
            rxId: r._id,
            body: reject(),
            staff,
            now: clock.now(),
          }),
        ),
        delay(i % 2 === 0 ? head : 0).then(async () => {
          const { paymentId } = await payAtGateway(o);
          return capturePayment({ order: o, paymentId, source: "webhook", now: clock.now() });
        }),
      ]);
      expect(decided.ok).toBe(true);
      // `already`: the decision's own gateway check applied it first.
      expect(["placed", "refunding", "already"]).toContain(captured);
      const after = await order(o);
      expect(after).toMatchObject({
        status: "cancelled",
        cancel: { reason: "prescription_rejected", by: "staff" },
        payment: { status: "refunded" },
      });
      // The capture first: the cascade cancelled the placed order. The decision first: it
      // cancelled the unpaid one, and the capture refunded itself.
      seen[after.statusHistory.length === 2 ? "captureFirst" : "decisionFirst"] += 1;
    }
    expect(seen.captureFirst).toBeGreaterThan(0);
    expect(seen.decisionFirst).toBeGreaterThan(0);
  }, 60_000);

  it.each(["cod", "prepaid"] as const)(
    "a rejection racing a %s placement, in both commit orders, never leaves it open",
    async (method) => {
      vi.stubEnv("ONLINE_PAYMENTS_PREVIEW", "1");
      resetEnvForTests();
      const staff = await staffCtx();
      const outcomes: string[] = [];
      for (let i = 0; i < 12; i++) {
        const shopper = await seedShopper();
        const decide = () =>
          decideRx({
            rxId: shopper.rx._id,
            body: reject("patient_mismatch", "approved"),
            staff,
            now: clock.now(),
          });
        const place = async () =>
          placeOrder({
            user: shopper.user,
            input: await placeInput(shopper, { method }),
            now: clock.now(),
          });
        let placed: Awaited<ReturnType<typeof place>>;
        if (i % 3 === 0) {
          // The decision commits after the placement's checks, before its transaction.
          hooks.beforeNumber = async () => {
            hooks.beforeNumber = null;
            expect((await decide()).ok).toBe(true);
          };
          placed = await place();
        } else if (i % 3 === 1) {
          // The placement commits first; the decision's cascade cancels it.
          placed = await place();
          expect((await decide()).ok).toBe(true);
        } else {
          const [p, d] = await Promise.all([place(), decide()]);
          expect(d.ok).toBe(true);
          placed = p;
        }
        expect((await rx(shopper.rx._id)).status).toBe("rejected");
        if (!placed.ok) {
          // The decision committed before the placement's checks read the Rx.
          expect(placed.error).toBe("rx_rejected");
          outcomes.push("refused");
          continue;
        }
        const after = await order(placed.order);
        expect(after.status).toBe("cancelled");
        expect(await outbox(after)).toContain("rx_rejected:sms");
        outcomes.push(after.cancel!.by);
      }
      // Both commit orders occurred: the placement's own cancel and the cascade's.
      expect(outcomes).toContain("system");
      expect(outcomes).toContain("staff");
      vi.unstubAllEnvs();
      resetEnvForTests();
    },
    90_000,
  );
});

describe("logs", () => {
  it("never logs a patient name, doctor name or registration number", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    const staff = await staffCtx();
    const r = await pendingRx();
    await seedOrder({ userId: r.userId, rxId: r._id });
    expect((await decideRx({ rxId: r._id, body: approve(), staff, now: clock.now() })).ok).toBe(
      true,
    );
    expect(
      (
        await decideRx({
          rxId: r._id,
          body: reject("patient_mismatch", "approved"),
          staff,
          now: clock.now(),
        })
      ).ok,
    ).toBe(true);
    const printed = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    for (const secret of [PATIENT, DOCTOR, DOCTOR_REG, staff.user.staff!.pharmacistRegNo!]) {
      expect(printed).not.toContain(secret);
    }
    // Nor in the audit rows.
    const rows = JSON.stringify(await (await db()).collection(AUDIT).find().toArray());
    for (const secret of [PATIENT, DOCTOR, DOCTOR_REG, staff.user.staff!.pharmacistRegNo!]) {
      expect(rows).not.toContain(secret);
    }
  });
});
