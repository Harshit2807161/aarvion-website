import { ObjectId } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as DASHBOARD } from "@/app/api/admin/dashboard/route";
import { GET as LIST } from "@/app/api/admin/orders/route";
import { GET as DETAIL } from "@/app/api/admin/orders/[number]/route";
import { POST as ACT } from "@/app/api/admin/orders/[number]/actions/route";
import { dashboardCounts, listOrdersForStaff } from "@/server/admin/orders";
import type { AuditEntry } from "@/server/audit";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests } from "@/server/deps";
import { ORDERS_COLLECTION, staffQueueFilter, type OrderDoc } from "@/server/orders/orders";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { getReq, jsonPost } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder, seedRx } from "../helpers/orders";
import { seedStaff } from "../helpers/staff";

/** Staff order reads, the dashboard counts and the order routes (Task D7). */
const AUDIT = "audit_logs";
const HOUR = 3_600_000;
let clock: ReturnType<typeof installClock>;

beforeAll(async () => {
  resetDepsForTests();
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  clock = installClock("2026-11-29T05:00:00Z"); // 10:30 IST
  await clearCollections(
    ORDERS_COLLECTION,
    PRESCRIPTIONS_COLLECTION,
    AUDIT,
    USERS_COLLECTION,
    SESSIONS_COLLECTION,
    RATE_LIMITS_COLLECTION,
  );
});
afterEach(() => vi.restoreAllMocks());

const db = async () => getDb();
const audits = async (action: AuditEntry["action"]) =>
  (await db()).collection<AuditEntry>(AUDIT).find({ action }).toArray();
const ctx = (number: string) => ({ params: Promise.resolve({ number }) });
const setOrder = async (o: OrderDoc, set: Record<string, unknown>) =>
  (await db()).collection<OrderDoc>(ORDERS_COLLECTION).updateOne({ _id: o._id }, { $set: set });
const mk = async (status: OrderDoc["status"], extra: Partial<OrderDoc> = {}) =>
  seedOrder({ status, ...extra });
const list = async (cookie: string, qs = "") => LIST(getReq(`/api/admin/orders${qs}`, { cookie }));
const detail = async (cookie: string, number: string) =>
  DETAIL(getReq(`/api/admin/orders/${number}`, { cookie }), ctx(number));
const act = async (cookie: string, number: string, body: unknown) =>
  ACT(jsonPost(`/api/admin/orders/${number}/actions`, body, { cookie }), ctx(number));

describe("dashboardCounts", () => {
  it("counts pending Rx, confirmed, packed and today's orders by the IST day", async () => {
    const uid = new ObjectId();
    await seedRx(uid, { status: "pending" });
    await seedRx(uid, { status: "pending" });
    await seedRx(uid, { status: "approved" });
    const old = new Date(clock.now().getTime() - 2 * 24 * HOUR);
    await mk("confirmed", { createdAt: old });
    await mk("packed", { createdAt: old });
    // 00:10 IST today is 18:40Z on the previous UTC day; 23:50 IST yesterday is not today.
    await mk("placed", { createdAt: new Date("2026-11-28T18:40:00Z") });
    await mk("placed", { createdAt: new Date("2026-11-29T04:00:00Z") });
    await mk("placed", {
      createdAt: new Date("2026-11-29T04:30:00Z"),
      payment: {
        method: "prepaid",
        status: "pending",
        gatewayOrderId: null,
        paymentId: null,
        paidAt: null,
        codCollectedAt: null,
        refund: null,
      },
    });
    await mk("placed", { createdAt: new Date("2026-11-28T18:20:00Z") });
    const c = await dashboardCounts(clock.now());
    expect(c).toMatchObject({
      rxPending: 2,
      toPack: 1,
      toShip: 1,
      today: { total: 3, cod: 2, prepaid: 1 },
    });
  });

  it("counts placed orders only a staff confirm can move: no Rx, or an approved one (needsConfirm)", async () => {
    const uid = new ObjectId();
    const noRx = await mk("placed", { rxId: null, rxRequired: false });
    const approved = await mk("placed", { rxId: (await seedRx(uid, { status: "approved" }))._id });
    await mk("placed", { rxId: (await seedRx(uid, { status: "pending" }))._id });
    await mk("placed", { rxId: (await seedRx(uid, { status: "rejected" }))._id });
    // Approved but lapsed at the clock (dated 8 months ago): a confirm would be refused.
    await mk("placed", {
      rxId: (
        await seedRx(uid, {
          status: "approved",
          rxDate: new Date(clock.now().getTime() - 240 * 24 * HOUR),
        })
      )._id,
    });
    await mk("confirmed", { rxId: null, rxRequired: false });
    await mk("on_hold", { rxId: null, rxRequired: false });
    expect((await dashboardCounts(clock.now())).needsConfirm).toBe(2);
    // The cell's link lands on exactly this set.
    const { cookie } = await seedStaff("operations");
    const rows = (await (await list(cookie, "?queue=needs_confirm")).json()).rows as {
      number: string;
    }[];
    expect(rows.map((r) => r.number).sort()).toEqual([noRx.number, approved.number].sort());
    // Combined with the payment method: the COD ones only.
    await setOrder(approved, { "payment.method": "prepaid", "payment.status": "paid" });
    const cod = (await (await list(cookie, "?queue=needs_confirm&method=cod")).json()).rows;
    expect(cod.map((r: { number: string }) => r.number)).toEqual([noRx.number]);
    const online = (await (await list(cookie, "?queue=needs_confirm&method=prepaid")).json()).rows;
    expect(online.map((r: { number: string }) => r.number)).toEqual([approved.number]);
  });

  it("counts the queues and leaves D8's and D13's counts at 0 and null", async () => {
    const base = { rxId: null, rxRequired: false } as const;
    await mk("pending_payment", { ...base }).then((o) =>
      setOrder(o, { "payment.checkBlocked": true }),
    );
    // A placed order with the flag set is not in the check-blocked queue (ruling R17).
    await mk("placed", { ...base }).then((o) => setOrder(o, { "payment.checkBlocked": true }));
    await mk("cancelled", { ...base }).then((o) =>
      setOrder(o, { "payment.refund": { id: null, blocked: "rejected" } }),
    );
    await mk("delivered", { ...base });
    const c = await dashboardCounts(clock.now());
    expect(c.queues).toEqual({
      mismatches: 0,
      checkBlocked: 1,
      refundsBlocked: 1,
      codToCollect: 1,
      returnsOpen: 0,
      returnsCashDue: 0,
      rxLapsed: 0,
      deadNotifications: 0,
    });
  });

  it("lists orders on an approved Rx that has lapsed at now (rx_lapsed): placed, confirmed or packed", async () => {
    const uid = new ObjectId();
    const lapsedRx = (
      await seedRx(uid, {
        status: "approved",
        rxDate: new Date(clock.now().getTime() - 240 * 24 * HOUR), // 8 months ago
      })
    )._id;
    const ended = (
      await seedRx(uid, { status: "approved", validUntil: new Date(clock.now().getTime() - HOUR) })
    )._id;
    const placed = await mk("placed", { rxId: lapsedRx });
    const confirmed = await mk("confirmed", { rxId: ended });
    const packed = await mk("packed", { rxId: lapsedRx });
    // Not in it: shipped or on hold already, a valid Rx, a pending or rejected Rx, no Rx.
    await mk("shipped", { rxId: lapsedRx });
    await mk("on_hold", { rxId: lapsedRx });
    await mk("confirmed", { rxId: (await seedRx(uid, { status: "approved" }))._id });
    await mk("placed", { rxId: (await seedRx(uid, { status: "pending" }))._id });
    await mk("placed", { rxId: (await seedRx(uid, { status: "rejected" }))._id });
    await mk("placed", { rxId: null, rxRequired: false });
    expect((await dashboardCounts(clock.now())).queues.rxLapsed).toBe(3);
    const { cookie } = await seedStaff("operations");
    const rows = (await (await list(cookie, "?queue=rx_lapsed")).json()).rows as {
      number: string;
    }[];
    expect(rows.map((r) => r.number).sort()).toEqual(
      [placed.number, confirmed.number, packed.number].sort(),
    );
  });

  it("puts an Rx in rx_lapsed from the instant it stops being valid, not before (validUntil is exclusive)", async () => {
    const uid = new ObjectId();
    const now = clock.now();
    const endsNow = await mk("placed", {
      rxId: (await seedRx(uid, { status: "approved", validUntil: now }))._id,
    });
    await mk("placed", {
      rxId: (await seedRx(uid, { status: "approved", validUntil: new Date(now.getTime() + 1) }))
        ._id,
    });
    const { cookie } = await seedStaff("operations");
    const rows = (await (await list(cookie, "?queue=rx_lapsed")).json()).rows as {
      number: string;
    }[];
    expect(rows.map((r) => r.number)).toEqual([endsNow.number]);
  });

  it("lists approved COD returns whose cash-back is not recorded (returns_cash_due)", async () => {
    const ret = (over: Record<string, unknown>) => ({
      status: "approved",
      reason: "damaged",
      reportedAt: clock.now(),
      note: null,
      openedAt: clock.now(),
      openedBy: new ObjectId(),
      decidedAt: clock.now(),
      decidedBy: new ObjectId(),
      settlement: "offline",
      settledAt: null,
      settledBy: null,
      ...over,
    });
    const due = await mk("delivered");
    await setOrder(due, { return: ret({}) });
    const settled = await mk("delivered");
    await setOrder(settled, { return: ret({ settledAt: clock.now() }) });
    const open = await mk("delivered");
    await setOrder(open, { return: ret({ status: "open", settlement: null }) });
    const { cookie } = await seedStaff("operations");
    const rows = (await (await list(cookie, "?queue=returns_cash_due")).json()).rows as {
      number: string;
    }[];
    expect(rows.map((r) => r.number)).toEqual([due.number]);
    expect((await dashboardCounts(clock.now())).queues.returnsCashDue).toBe(1);
  });
});

/** One node of an explain's winning plan (classic or SBE `queryPlan`). */
type PlanNode = {
  stage?: string;
  indexName?: string;
  queryPlan?: PlanNode;
  inputStage?: PlanNode;
  inputStages?: PlanNode[];
};
/** Every stage of the winning plan, with the index it scans when it scans one. */
function planStages(node: PlanNode): { stage: string; indexName?: string }[] {
  if (node.queryPlan) return planStages(node.queryPlan);
  const self = node.stage
    ? [{ stage: node.stage, ...(node.indexName ? { indexName: node.indexName } : {}) }]
    : [];
  const kids = [...(node.inputStage ? [node.inputStage] : []), ...(node.inputStages ?? [])];
  return [...self, ...kids.flatMap(planStages)];
}

describe("the return queues' index", () => {
  it("is registered as a partial index on return.status, updatedAt, _id", async () => {
    const idx = (await (await db()).collection(ORDERS_COLLECTION).indexes()).find(
      (i) => i.name === "return_status_updatedAt_id",
    );
    expect(idx).toMatchObject({
      key: { "return.status": 1, updatedAt: 1, _id: 1 },
      partialFilterExpression: { "return.status": { $type: "string" } },
    });
  });

  it.each(["return_open", "returns_cash_due"] as const)(
    "%s is read through it, in the list's keyset order",
    async (queue) => {
      // Two delivered orders without a return: the status index would have rows to offer.
      await mk("delivered");
      await mk("delivered");
      const explained = (await (
        await db()
      )
        .collection<OrderDoc>(ORDERS_COLLECTION)
        .find({ $and: [await staffQueueFilter(queue, clock.now())] })
        .sort({ updatedAt: 1, _id: 1 })
        .explain("queryPlanner")) as { queryPlanner: { winningPlan: PlanNode } };
      const stages = planStages(explained.queryPlanner.winningPlan);
      expect(stages).toContainEqual({ stage: "IXSCAN", indexName: "return_status_updatedAt_id" });
      expect(stages.map((st) => st.stage)).not.toContain("SORT");
    },
  );
});

// D24 Minor 9 (D19 carry): the dashboard counts and lists these on every load; without an index
// each was a scan of every order (or every delivered one).
describe("the payment queues' partial indexes", () => {
  const CASES = [
    {
      queue: "refund_blocked",
      name: "refund_blocked_updatedAt_id",
      key: { updatedAt: 1, _id: 1 },
      partial: { "payment.refund.blocked": { $type: "string" } },
      match: { "payment.refund": { id: null, blocked: "rejected" } },
    },
    {
      queue: "refund_pending",
      name: "refund_pending_updatedAt_id",
      key: { updatedAt: 1, _id: 1 },
      partial: { "payment.status": "refund_pending" },
      match: { "payment.status": "refund_pending" },
    },
    {
      queue: "cod_to_collect",
      name: "cod_to_collect_updatedAt_id",
      key: { "payment.codCollectedAt": 1, updatedAt: 1, _id: 1 },
      partial: { status: "delivered", "payment.method": "cod" },
      match: { "payment.method": "cod", "payment.codCollectedAt": null },
    },
  ] as const;

  it.each(CASES)("$queue is read through $name, in the list's keyset order", async (c) => {
    const idx = (await (await db()).collection(ORDERS_COLLECTION).indexes()).find(
      (i) => i.name === c.name,
    );
    expect(idx).toMatchObject({ key: c.key, partialFilterExpression: c.partial });
    // Delivered orders outside the queue (a seeded order is COD and uncollected, so these two are
    // collected): the status and updatedAt indexes would have rows to offer.
    for (let i = 0; i < 2; i++) {
      await setOrder(await mk("delivered"), { "payment.codCollectedAt": clock.now() });
    }
    await setOrder(await mk("delivered"), c.match);
    const explained = (await (
      await db()
    )
      .collection<OrderDoc>(ORDERS_COLLECTION)
      .find({ $and: [await staffQueueFilter(c.queue, clock.now())] })
      .sort({ updatedAt: 1, _id: 1 })
      .explain("queryPlanner")) as { queryPlanner: { winningPlan: PlanNode } };
    const stages = planStages(explained.queryPlanner.winningPlan);
    expect(stages).toContainEqual({ stage: "IXSCAN", indexName: c.name });
    expect(stages.map((st) => st.stage)).not.toContain("SORT");
  });
});

describe("listOrdersForStaff and GET /api/admin/orders", () => {
  it("lists a status oldest change first, 50 a page, with a cursor", async () => {
    const { cookie } = await seedStaff("operations");
    const made: OrderDoc[] = [];
    for (let i = 0; i < 52; i++) {
      const o = await mk("placed", { rxId: null, rxRequired: false });
      await setOrder(o, { updatedAt: new Date(1_800_000_000_000 + (51 - i) * 1000) });
      made.push(o);
    }
    await mk("confirmed");
    const first = await (await list(cookie, "?status=placed")).json();
    expect(first.rows).toHaveLength(50);
    expect(first.rows[0].number).toBe(made[51]!.number); // the oldest change
    expect(first.rows.at(-1).number).toBe(made[2]!.number);
    expect(first.next).toMatch(new RegExp(`^\\d+\\.${made[2]!._id.toHexString()}$`));
    const second = await (await list(cookie, `?status=placed&after=${first.next}`)).json();
    expect(second.rows.map((r: { number: string }) => r.number)).toEqual([
      made[1]!.number,
      made[0]!.number,
    ]);
    expect(second.next).toBeNull();
  });

  it("pages on the sort key: acting on page 1's last row leaves no gap (I1)", async () => {
    const { cookie } = await seedStaff("operations");
    const made: OrderDoc[] = [];
    for (let i = 0; i < 53; i++) {
      const o = await mk("placed", { rxId: null, rxRequired: false });
      await setOrder(o, { updatedAt: new Date(1_800_000_000_000 + (52 - i) * 1000) });
      made.push(o);
    }
    const first = await (await list(cookie, "?status=placed")).json();
    expect(first.rows.at(-1).number).toBe(made[3]!.number);
    // Staff act on the last row: its updatedAt jumps past every other order.
    await setOrder(made[3]!, { updatedAt: new Date(1_900_000_000_000) });
    const second = await (await list(cookie, `?status=placed&after=${first.next}`)).json();
    expect(second.rows.map((r: { number: string }) => r.number)).toEqual([
      made[2]!.number,
      made[1]!.number,
      made[0]!.number,
      made[3]!.number, // moved to the end of the queue, seen once more at most
    ]);
  });

  it("answers 400 invalid_cursor for a garbage cursor", async () => {
    const { cookie } = await seedStaff("operations");
    for (const after of ["abc", "12.zz", "1800000000000", "-1.aaaaaaaaaaaaaaaaaaaaaaaa"]) {
      const res = await list(cookie, `?after=${after}`);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_cursor" });
    }
  });

  it("filters by queue and by number, and refuses an unknown parameter", async () => {
    const { cookie } = await seedStaff("operations");
    const blocked = await mk("cancelled");
    await setOrder(blocked, { "payment.refund": { id: null, blocked: "already_refunded" } });
    await mk("cancelled", { rxId: null });
    const q = await (await list(cookie, "?queue=refund_blocked")).json();
    expect(q.rows.map((r: { number: string }) => r.number)).toEqual([blocked.number]);
    expect(q.rows[0].flags.refundBlocked).toBe("already_refunded");
    const one = await (await list(cookie, `?number=${blocked.number}`)).json();
    expect(one.rows).toHaveLength(1);
    expect((await list(cookie, "?bogus=1")).status).toBe(400);
    expect((await list(cookie, "?status=nope")).status).toBe(400);
    expect((await list(cookie, "?number=AAR-1")).status).toBe(400);
  });

  it("filters by payment method, alone and with a status, and refuses an unknown method", async () => {
    const { cookie } = await seedStaff("operations");
    const cod = await mk("confirmed");
    const online = await mk("confirmed");
    await setOrder(online, { "payment.method": "prepaid", "payment.status": "paid" });
    await mk("placed");
    const numbers = async (qs: string) =>
      ((await (await list(cookie, qs)).json()).rows as { number: string }[]).map((r) => r.number);
    expect(await numbers("?method=prepaid")).toEqual([online.number]);
    expect(await numbers("?method=cod&status=confirmed")).toEqual([cod.number]);
    expect(await numbers("?method=prepaid&status=placed")).toEqual([]);
    expect((await list(cookie, "?method=online")).status).toBe(400);
  });

  it("shows the Rx as a status only, expired derived, and no patient name", async () => {
    const { cookie } = await seedStaff("operations");
    const uid = new ObjectId();
    const rx = await seedRx(uid, {
      rxDate: new Date("2026-01-01T00:00:00Z"),
      patientName: "Patient Zed",
    });
    const o = await mk("placed", { userId: uid, rxId: rx._id });
    const res = await list(cookie, `?number=${o.number}`);
    const text = await res.text();
    expect(JSON.parse(text).rows[0].rxStatus).toBe("expired");
    expect(text).not.toContain("Patient Zed");
    const rows = await listOrdersForStaff({ number: o.number }, clock.now());
    expect(rows.rows[0]).toMatchObject({ customerName: "Test Customer", method: "cod" });
  });

  it("marks a delivered COD order's cash as collected, not unpaid, once it is recorded (V3 M1)", async () => {
    const cash = new Date("2026-11-28T09:00:00Z");
    const collected = await mk("delivered", { rxId: null, rxRequired: false }).then(async (o) => {
      await setOrder(o, { "payment.codCollectedAt": cash });
      return o;
    });
    const owed = await mk("delivered", { rxId: null, rxRequired: false });
    const flags = async (n: string) =>
      (await listOrdersForStaff({ number: n }, clock.now())).rows[0]!;
    // The payment status stays "pending" by design; the flags say where the cash stands.
    expect(await flags(collected.number)).toMatchObject({
      paymentStatus: "pending",
      flags: { codCollected: true, codToCollect: false },
    });
    expect(await flags(owed.number)).toMatchObject({
      paymentStatus: "pending",
      flags: { codCollected: false, codToCollect: true },
    });
  });
});

describe("GET /api/admin/orders/[number]", () => {
  it("answers actions for a packed order and writes one order.view row per GET", async () => {
    const { cookie, user } = await seedStaff("operations");
    const o = await mk("packed");
    const body = await (await detail(cookie, o.number)).json();
    expect(body.order.actions).toEqual(["ship", "hold", "cancel"]);
    expect(body.order.address.line1).toBe("1 Test Street");
    expect(body.order.rx).toEqual({ id: o.rxId!.toHexString(), status: "approved" });
    await detail(cookie, o.number);
    const rows = await audits("order.view");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      actor: { type: "user", userId: user._id, role: "operations" },
      target: { type: "order", id: o._id.toHexString() },
    });
    expect(rows[0]!.meta).toBeUndefined();
  });

  it("never carries the patient name or the review, and 404s a bad or unknown number", async () => {
    const { cookie } = await seedStaff("operations");
    const uid = new ObjectId();
    const rx = await seedRx(uid, { patientName: "Patient Zed" });
    const o = await mk("placed", { userId: uid, rxId: rx._id });
    const text = await (await detail(cookie, o.number)).text();
    expect(text).not.toContain("Patient Zed");
    expect(Object.keys(JSON.parse(text).order.rx).sort()).toEqual(["id", "status"]);
    for (const n of ["nope", "AAR-2611-99999"]) {
      const res = await detail(cookie, n);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
    }
    expect(await audits("order.view")).toHaveLength(1);
  });

  it("fails closed with a 500 and no order when the audit row cannot be written", async () => {
    const { cookie } = await seedStaff("operations");
    const o = await mk("placed");
    const { Collection } = await import("mongodb");
    const real = Collection.prototype.insertOne;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(Collection.prototype, "insertOne").mockImplementation(function (
      this: InstanceType<typeof Collection>,
      ...args: Parameters<typeof real>
    ) {
      if (this.collectionName === AUDIT) return Promise.reject(new Error("audit down"));
      return real.apply(this, args);
    } as typeof real);
    const res = await detail(cookie, o.number);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "internal_error" });
  });

  it("sends only the status, reason and settlement of a return, never the note or staff ids", async () => {
    const { cookie } = await seedStaff("pharmacist");
    const o = await mk("delivered");
    await setOrder(o, {
      return: {
        reason: "damaged",
        reportedAt: clock.now(),
        openedAt: clock.now(),
        openedBy: new ObjectId(),
        status: "approved",
        decidedAt: clock.now(),
        decidedBy: new ObjectId(),
        settlement: "offline",
        note: "customer was rude about the courier",
        settledAt: clock.now(),
        settledBy: new ObjectId(),
      },
    });
    const body = (await (await detail(cookie, o.number)).json()).order;
    expect(body.return).toEqual({
      status: "approved",
      reason: "damaged",
      settlement: "offline",
      settled: true,
    });
    expect(JSON.stringify(body)).not.toMatch(/rude|openedBy|decidedBy|settledBy|note/);
  });

  it("lists the customer's other live orders and flags a shared cart revision (R15)", async () => {
    const { cookie } = await seedStaff("operations");
    const uid = new ObjectId();
    const rx = await seedRx(uid);
    const a = await mk("placed", { userId: uid, rxId: rx._id, cartRev: 7 });
    const dup = await mk("placed", { userId: uid, rxId: rx._id, cartRev: 7 });
    const other = await mk("confirmed", { userId: uid, rxId: rx._id, cartRev: 8 });
    await mk("cancelled", { userId: uid, rxId: rx._id, cartRev: 7 });
    await mk("placed"); // another customer
    const view = (await (await detail(cookie, a.number)).json()).order;
    const byNumber = Object.fromEntries(
      view.otherOrders.map((o: { number: string }) => [o.number, o]),
    );
    expect(Object.keys(byNumber).sort()).toEqual([dup.number, other.number].sort());
    expect(byNumber[dup.number]).toMatchObject({ possibleDuplicate: true, status: "placed" });
    expect(byNumber[other.number].possibleDuplicate).toBe(false);
  });

  it("gives an on-hold order its auto-cancel date (R8)", async () => {
    const { cookie } = await seedStaff("operations");
    const o = await mk("on_hold", {
      statusHistory: [{ from: "placed", to: "on_hold", at: clock.now(), by: "staff" }],
    });
    const order = (await (await detail(cookie, o.number)).json()).order;
    expect(order.holdAutoCancelAt).toBe(
      new Date(clock.now().getTime() + 7 * 24 * HOUR).toISOString(),
    );
  });
});

describe("roles and the dashboard route", () => {
  it("lets a pharmacist read orders but not act; operations do both", async () => {
    const ph = await seedStaff("pharmacist");
    const ops = await seedStaff("operations");
    const o = await mk("placed");
    expect((await detail(ph.cookie, o.number)).status).toBe(200);
    expect((await act(ph.cookie, o.number, { action: "confirm", expectedRev: 0 })).status).toBe(
      403,
    );
    expect((await detail(ops.cookie, o.number)).status).toBe(200);
    expect((await act(ops.cookie, o.number, { action: "confirm", expectedRev: 0 })).status).toBe(
      200,
    );
  });

  it("answers 401 without a session and serves the counts to a pharmacist", async () => {
    expect((await LIST(getReq("/api/admin/orders"))).status).toBe(401);
    expect((await DASHBOARD(getReq("/api/admin/dashboard"))).status).toBe(401);
    const { cookie } = await seedStaff("pharmacist");
    const res = await DASHBOARD(getReq("/api/admin/dashboard", { cookie }));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect((await res.json()).queues.deadNotifications).toBe(0);
  });
});

describe("POST /api/admin/orders/[number]/actions", () => {
  it("answers 409 stale with the order brief for an old expectedRev", async () => {
    const { cookie } = await seedStaff("operations");
    const o = await mk("packed");
    await setOrder(o, { rev: 3 });
    const res = await act(cookie, o.number, {
      action: "ship",
      courier: "Blue Dart",
      awb: "7743 2209 187",
      expectedRev: 0,
    });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe("stale");
    expect(body.order).toEqual({
      number: o.number,
      status: "packed",
      rev: 3,
      actions: ["ship", "hold", "cancel"],
    });
    const text = JSON.stringify(body);
    for (const pii of ["Test Customer", "1 Test Street", "9876543210", "400001", "address"]) {
      expect(text).not.toContain(pii);
    }
  });

  it("answers a malformed body 400 without reading the orders collection", async () => {
    const { cookie } = await seedStaff("operations");
    const o = await mk("packed");
    const { Collection } = await import("mongodb");
    const touched: string[] = [];
    for (const m of ["findOne", "find", "countDocuments", "aggregate"] as const) {
      const real = Collection.prototype[m] as (...a: unknown[]) => unknown;
      vi.spyOn(Collection.prototype, m).mockImplementation(function (
        this: InstanceType<typeof Collection>,
        ...args: unknown[]
      ) {
        if (this.collectionName === ORDERS_COLLECTION) touched.push(m);
        return real.apply(this, args);
      } as never);
    }
    for (const body of [
      { action: "ship", courier: "O'Neil", awb: "7743", expectedRev: 0 },
      { action: "confirm" },
      { action: "confirm", expectedRev: 0, extra: 1 },
    ]) {
      expect((await act(cookie, o.number, body)).status).toBe(400);
    }
    expect(touched).toEqual([]);
    vi.restoreAllMocks();
    const fresh = await (
      await db()
    )
      .collection<OrderDoc>(ORDERS_COLLECTION)
      .findOne({ _id: o._id });
    expect(fresh!.status).toBe("packed");
  });

  it("ships with a 200 order brief", async () => {
    const { cookie } = await seedStaff("operations");
    const o = await mk("packed");
    const ok = await act(cookie, o.number, {
      action: "ship",
      courier: "Blue Dart",
      awb: "7743 2209 187",
      expectedRev: 0,
    });
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.order).toMatchObject({
      status: "shipped",
      rev: 1,
      actions: ["deliver", "return_to_sender"],
    });
    expect(JSON.stringify(body)).not.toContain("Test Customer");
    expect(await audits("order.status")).toHaveLength(1);
    expect(body.refund).toBeNull();
    expect(await audits("order.view")).toHaveLength(0);
  });

  it("marks COD cash collected through cod_collected, and 404s an unknown order", async () => {
    const { cookie } = await seedStaff("operations");
    const o = await mk("delivered");
    const ok = await act(cookie, o.number, { action: "cod_collected", expectedRev: 0 });
    expect(ok.status).toBe(200);
    expect((await ok.json()).order.actions).toEqual([]);
    expect(await audits("order.cod_collected")).toHaveLength(1);
    const again = await act(cookie, o.number, { action: "cod_collected", expectedRev: 1 });
    expect(again.status).toBe(409);
    expect((await again.json()).error).toBe("already_collected");
    const none = await act(cookie, "AAR-2611-99998", { action: "pack", expectedRev: 0 });
    expect(none.status).toBe(404);
  });

  it("refuses a foreign Origin and a rate-limited staff member", async () => {
    const { cookie } = await seedStaff("operations");
    const o = await mk("placed");
    const res = await ACT(
      jsonPost(
        `/api/admin/orders/${o.number}/actions`,
        { action: "confirm", expectedRev: 0 },
        { cookie, origin: "https://evil.example" },
      ),
      ctx(o.number),
    );
    expect(res.status).toBe(403);
    for (let i = 0; i < 300; i++) {
      await act(cookie, o.number, { action: "bogus" });
    }
    expect((await act(cookie, o.number, { action: "confirm", expectedRev: 0 })).status).toBe(429);
  });
});

describe("logs", () => {
  it("writes no customer name or address to the console on any route", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    const { cookie } = await seedStaff("operations");
    const o = await mk("placed");
    await list(cookie);
    await detail(cookie, o.number);
    await act(cookie, o.number, { action: "confirm", expectedRev: 0 });
    await act(cookie, o.number, { action: "confirm", expectedRev: 0 });
    await DASHBOARD(getReq("/api/admin/dashboard", { cookie }));
    const out = spies.flatMap((s) => s.mock.calls.map((c) => String(c[0]))).join("\n");
    for (const secret of ["Test Customer", "1 Test Street", "Test Area", "9876543210", "400001"]) {
      expect(out).not.toContain(secret);
    }
  });
});
