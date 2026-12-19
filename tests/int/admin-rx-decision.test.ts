import { Collection, ObjectId } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { requireStaff, type StaffContext } from "@/server/admin/guard";
import { getRxForStaff } from "@/server/admin/rx-queue";
import { decideRx, RxDecisionBody } from "@/server/admin/rx-review";
import type { AuditEntry } from "@/server/audit";
import type { StaffRole } from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests } from "@/server/deps";
import { NOTIFICATIONS_COLLECTION, type NotificationDoc } from "@/server/notifications/outbox";
import { RX_HOLD_REASON } from "@/server/admin/rules";
import {
  applyTransition,
  ORDERS_COLLECTION,
  RX_NOT_APPROVED_HOLD_REASON,
  type OrderDoc,
} from "@/server/orders/orders";
import { placeOrder } from "@/server/orders/place";
import { PRESCRIPTIONS_COLLECTION, type RxDoc } from "@/server/prescriptions/prescriptions";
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
  await clearCollections(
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
  it("holds a placed order on a pending Rx with rx_rejected", async () => {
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
      cascade: { moved: [{ number: o.number, to: "on_hold" }], untouched: [] },
    });
    const held = await order(o);
    expect(held).toMatchObject({ status: "on_hold", rev: 1 });
    expect(lastReason(held)).toBe("rx_rejected");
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

  it("reports an order already on hold (D24 Minor 6): left as it is, sent nothing", async () => {
    const staff = await staffCtx();
    const r = await pendingRx();
    const o = await seedOrder({ userId: r.userId, rxId: r._id, status: "on_hold" });
    const res = await decideRx({
      rxId: r._id,
      body: reject("unreadable"),
      staff,
      now: clock.now(),
    });
    expect(res).toMatchObject({
      ok: true,
      cascade: { moved: [], untouched: [{ number: o.number, status: "on_hold", why: "no_edge" }] },
    });
    expect(await order(o)).toMatchObject({ status: "on_hold", rev: 0 });
    expect(await outboxCount()).toBe(0);
    expect((await audits("rx.reject"))[0]).toMatchObject({ meta: { moved: 0, untouched: 1 } });
  });

  it("revoking holds confirmed and packed orders, flags the paid one, and leaves a shipped one (O2 carry)", async () => {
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
      ]),
    );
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
      meta: { revoked: true, reason: "patient_mismatch", moved: 2, untouched: 1 },
    });
    for (const o of [a, b]) {
      expect(await outbox(o)).toEqual(["rx_rejected:email", "rx_rejected:sms"]);
    }
    expect(await outbox(c)).toEqual([]);
  });
});

describe("the expected status (ruling R5 refinement)", () => {
  it("needs `from`, and ties the notApproved hold label to the orders.ts constant", () => {
    const { from: _from, ...noFrom } = approve() as RxDecisionBody & { from: string };
    expect(RxDecisionBody.safeParse(noFrom).success).toBe(false);
    expect(RxDecisionBody.safeParse({ ...reject(), from: "rejected" }).success).toBe(false);
    expect(RX_HOLD_REASON.notApproved).toBe(RX_NOT_APPROVED_HOLD_REASON);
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
      expect(await order(o)).toMatchObject({ status: approved ? "confirmed" : "on_hold" });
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
  const LADDER = [0, 1, 3, 8, 25];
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
      expect(after.status).toBe("on_hold");
      expect(lastReason(after)).toBe("rx_revoked");
      const viaConfirmed = after.statusHistory.some((h) => h.to === "confirmed");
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
  const SYSTEM: AuditEntry["actor"] = { type: "system" };
  /** A prepaid order waiting for its payment on a pending Rx (usable at placement). */
  async function unpaidOnPendingRx() {
    const r = await pendingRx();
    const o = await seedOrder({
      userId: r.userId,
      rxId: r._id,
      status: "pending_payment",
      payment: { ...paid(), status: "pending", paymentId: null, paidAt: null },
    });
    return { r, o };
  }
  const capture = (o: OrderDoc) =>
    applyTransition({
      order: o,
      event: {
        type: "payment_captured",
        paymentId: `pay_live${o.number.slice(-5)}`,
        paidAt: clock.now(),
      },
      by: "system",
      actor: SYSTEM,
      now: clock.now(),
    });

  it("a payment captured after a rejection holds the order and flags the refund", async () => {
    const staff = await staffCtx();
    const { r, o } = await unpaidOnPendingRx();
    const res = await decideRx({
      rxId: r._id,
      body: reject("unreadable"),
      staff,
      now: clock.now(),
    });
    expect(res.ok && res.cascade.untouched).toEqual([
      { number: o.number, status: "pending_payment", why: "no_edge" },
    ]);
    expect((await capture(o)).ok).toBe(true);
    const after = await order(o);
    expect(after).toMatchObject({ status: "on_hold", payment: { status: "refund_pending" } });
    expect(lastReason(after)).toBe("prescription_not_approved");
    expect(await outbox(o)).toEqual([
      "order_placed:email",
      "order_placed:sms",
      "rx_rejected:email",
      "rx_rejected:sms",
    ]);
  });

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
        delay(i % 2 === 0 ? head : 0).then(() => capture(o)),
      ]);
      expect(decided.ok && captured.ok).toBe(true);
      const after = await order(o);
      expect(after).toMatchObject({ status: "on_hold", payment: { status: "refund_pending" } });
      // The capture first: the cascade held the placed order. The decision first: the capture
      // read the rejected Rx under its lock and held the order itself.
      const reason = lastReason(after);
      expect(["rx_rejected", "prescription_not_approved"]).toContain(reason);
      seen[reason === "rx_rejected" ? "captureFirst" : "decisionFirst"] += 1;
    }
    expect(seen.captureFirst).toBeGreaterThan(0);
    expect(seen.decisionFirst).toBeGreaterThan(0);
  }, 60_000);

  it("a rejection racing a COD placement, in both commit orders, never leaves it placed", async () => {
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
        placeOrder({ user: shopper.user, input: await placeInput(shopper), now: clock.now() });
      let placed: Awaited<ReturnType<typeof place>>;
      if (i % 3 === 0) {
        // The decision commits after the placement's checks, before its transaction.
        hooks.beforeNumber = async () => {
          hooks.beforeNumber = null;
          expect((await decide()).ok).toBe(true);
        };
        placed = await place();
      } else if (i % 3 === 1) {
        // The placement commits first; the decision's cascade holds it.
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
      expect(after.status).toBe("on_hold");
      outcomes.push(lastReason(after)!);
    }
    // Both commit orders occurred: the placement's own hold and the cascade's.
    expect(outcomes).toContain("prescription_not_approved");
    expect(outcomes).toContain("rx_revoked");
  }, 90_000);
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
