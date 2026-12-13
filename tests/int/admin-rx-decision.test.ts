import { Collection, ObjectId } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { requireStaff, type StaffContext } from "@/server/admin/guard";
import { decideRx, RxDecisionBody } from "@/server/admin/rx-review";
import type { AuditEntry } from "@/server/audit";
import type { StaffRole } from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests } from "@/server/deps";
import { NOTIFICATIONS_COLLECTION, type NotificationDoc } from "@/server/notifications/outbox";
import { applyTransition, ORDERS_COLLECTION, type OrderDoc } from "@/server/orders/orders";
import { PRESCRIPTIONS_COLLECTION, type RxDoc } from "@/server/prescriptions/prescriptions";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder, seedRx } from "../helpers/orders";
import { seedStaff } from "../helpers/staff";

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
  doctorName: DOCTOR,
  doctorRegNo: DOCTOR_REG,
  rxDate: "2026-11-20",
  attested: true,
  ...o,
});
const reject = (
  reason: "patient_mismatch" | "unreadable" = "patient_mismatch",
): RxDecisionBody => ({
  decision: "reject",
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

  it("lets one of two parallel approvals through; the other is already_reviewed", async () => {
    const r = await pendingRx();
    const o = await seedOrder({ userId: r.userId, rxId: r._id });
    const [a, b] = [await staffCtx(), await staffCtx()];
    const results = await Promise.all([
      decideRx({ rxId: r._id, body: approve(), staff: a, now: clock.now() }),
      decideRx({ rxId: r._id, body: approve(), staff: b, now: clock.now() }),
    ]);
    expect(results.filter((x) => x.ok)).toHaveLength(1);
    expect(results.filter((x) => !x.ok)).toEqual([{ ok: false, error: "already_reviewed" }]);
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
      pharmacistRegNo: staff.user.staff!.pharmacistRegNo,
    });
    expect((await audits("rx.reject"))[0]).toMatchObject({
      meta: { revoked: false, reason: "unreadable", moved: 1, untouched: 0 },
    });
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

    const res = await decideRx({ rxId: r._id, body: reject(), staff, now: clock.now() });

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

describe("refusals", () => {
  it("answers not_found, already_reviewed and pharmacist_reg_required without writing", async () => {
    const staff = await staffCtx();
    const now = clock.now();
    expect(await decideRx({ rxId: new ObjectId(), body: reject(), staff, now })).toEqual({
      ok: false,
      error: "not_found",
    });

    // R5: reviewRx's not_pending and final are both already_reviewed (409).
    const approved = await seedRx(new ObjectId());
    expect(await decideRx({ rxId: approved._id, body: approve(), staff, now })).toEqual({
      ok: false,
      error: "already_reviewed",
    });
    const rejected = await seedRx(new ObjectId(), { status: "rejected" });
    expect(await decideRx({ rxId: rejected._id, body: reject(), staff, now })).toEqual({
      ok: false,
      error: "already_reviewed",
    });

    // R5: the route lets pharmacists and admins in on rx.read; deciding needs a registration number.
    const r = await pendingRx();
    for (const nobody of [await staffCtx("pharmacist", { regNo: null }), await staffCtx("admin")]) {
      expect(await decideRx({ rxId: r._id, body: reject(), staff: nobody, now })).toEqual({
        ok: false,
        error: "pharmacist_reg_required",
      });
    }
    expect((await rx(r._id)).status).toBe("pending");
    expect(await (await db()).collection(AUDIT).countDocuments()).toBe(0);
  });
});

describe("Review Focus 1: a decision racing an order action", () => {
  const ROUNDS = 20;
  /**
   * Round `i`'s head start: even rounds delay the order action, odd rounds the decision, by 0 to
   * 4 ms, so both commit orders occur across the rounds (unstaggered, the action always won).
   */
  const stagger = <T>(i: number, side: "decision" | "action", run: () => Promise<T>) => {
    const ms = (side === "action") === (i % 2 === 0) ? Math.floor(i / 2) % 5 : 0;
    return new Promise((r) => setTimeout(r, ms)).then(run);
  };

  it("a revocation racing pack never leaves a packed or confirmed order on a rejected Rx", async () => {
    const staff = await staffCtx();
    const actor: AuditEntry["actor"] = { type: "user", userId: new ObjectId(), role: "operations" };
    for (let i = 0; i < ROUNDS; i++) {
      const r = await seedRx(new ObjectId());
      const o = await seedOrder({ userId: r.userId, rxId: r._id, status: "confirmed" });
      const [decided, packed] = await Promise.all([
        stagger(i, "decision", () =>
          decideRx({ rxId: r._id, body: reject(), staff, now: clock.now() }),
        ),
        stagger(i, "action", () =>
          applyTransition({
            order: o,
            event: { type: "pack" },
            by: "staff",
            actor,
            now: clock.now(),
          }),
        ),
      ]);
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
    }
  }, 60_000);

  it("a revocation racing ship leaves a shipped order only when the ship committed first", async () => {
    const staff = await staffCtx();
    for (let i = 0; i < ROUNDS; i++) {
      const r = await seedRx(new ObjectId());
      const o = await seedOrder({ userId: r.userId, rxId: r._id, status: "packed" });
      const [decided, shipped] = await Promise.all([
        stagger(i, "decision", () =>
          decideRx({ rxId: r._id, body: reject(), staff, now: clock.now() }),
        ),
        stagger(i, "action", () =>
          applyTransition({
            order: o,
            event: { type: "ship", courier: "Delhivery", awb: "77432209187" },
            by: "staff",
            actor: staff.actor,
            now: clock.now(),
          }),
        ),
      ]);
      if (!decided.ok) throw new Error(decided.error);
      const after = await order(o);
      if (after.status === "shipped") {
        // The ship won: the decision's run that committed saw it shipped (no edge to hold), and
        // the ship's Rx lock read the Rx still approved.
        expect(shipped.ok).toBe(true);
        expect(decided.cascade.untouched).toEqual([
          { number: o.number, status: "shipped", why: "no_edge" },
        ]);
      } else {
        expect(after.status).toBe("on_hold");
        expect(shipped.ok).toBe(false);
        expect(decided.cascade.moved).toEqual([{ number: o.number, to: "on_hold" }]);
        expect(lastReason(after)).toBe("rx_revoked");
      }
    }
  }, 60_000);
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
    expect((await decideRx({ rxId: r._id, body: reject(), staff, now: clock.now() })).ok).toBe(
      true,
    );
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
