import { type ClientSession, ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditEntry } from "@/server/audit";
import { getDb, getMongoClient } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { withTransaction } from "@/server/db/transaction";
import { resetDepsForTests } from "@/server/deps";
import {
  applyTransition,
  ORDERS_COLLECTION,
  type OrderDoc,
  type OrderStoreEvent,
} from "@/server/orders/orders";
import { PRESCRIPTIONS_COLLECTION, type RxDoc } from "@/server/prescriptions/prescriptions";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder } from "../helpers/orders";

/** applyTransition's Rx lock and the caller-session path. */
const AUDIT = "audit_logs";
const STAFF: AuditEntry["actor"] = { type: "user", userId: new ObjectId(), role: "admin" };
const SYSTEM: AuditEntry["actor"] = { type: "system" };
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
  clock = installClock("2026-11-29T05:00:00Z");
  await clearCollections(ORDERS_COLLECTION, PRESCRIPTIONS_COLLECTION, AUDIT);
});

const reread = async (o: OrderDoc) =>
  (await (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION).findOne({ _id: o._id }))!;
const rxDoc = async (o: OrderDoc) =>
  (await (await getDb()).collection<RxDoc>(PRESCRIPTIONS_COLLECTION).findOne({ _id: o.rxId! }))!;
const auditCount = async () => (await getDb()).collection(AUDIT).countDocuments();

/**
 * Updates of the Rx in progress on the server that have hit a write conflict: a write outside a
 * transaction retries while an open transaction holds the document, and shows here until it applies.
 */
async function rxWritesInConflict(rxId: ObjectId): Promise<number> {
  const db = await getDb();
  const ops = await (
    await getMongoClient()
  )
    .db("admin")
    .aggregate([
      { $currentOp: { allUsers: true } },
      {
        $match: {
          ns: `${db.databaseName}.${PRESCRIPTIONS_COLLECTION}`,
          op: "update",
          "command.q._id": rxId,
          writeConflicts: { $gt: 0 },
        },
      },
    ])
    .toArray();
  return ops.length;
}

function apply(order: OrderDoc, event: OrderStoreEvent, by: "staff" | "system" | "customer") {
  const actor =
    by === "staff"
      ? STAFF
      : by === "system"
        ? SYSTEM
        : ({ type: "user", userId: order.userId, role: "customer" } as const);
  return applyTransition({ order, event, by, actor, now: clock.now() });
}

describe("the Rx lock", () => {
  it("puts the Rx in the write set of an Rx-judging transition, and not of a refusal", async () => {
    const order = await seedOrder();
    // pack from placed is refused: our own transaction aborts, so the lock is undone.
    expect(await apply(order, { type: "pack" }, "staff")).toEqual({
      ok: false,
      error: "invalid_transition",
    });
    expect((await rxDoc(order)).lockRev).toBeUndefined();
    expect((await apply(order, { type: "confirm" }, "staff")).ok).toBe(true);
    expect((await rxDoc(order)).lockRev).toBe(1);
  });

  it("a revocation committed between the transaction's start and the lock conflicts; the retry refuses", async () => {
    const order = await seedOrder();
    let attempts = 0;
    const res = await withTransaction(async (session) => {
      attempts += 1;
      // The caller's transaction reads first, which fixes its snapshot.
      await (await getDb()).collection(ORDERS_COLLECTION).findOne({ _id: order._id }, { session });
      if (attempts === 1) {
        // A pharmacist's revocation commits after that snapshot, outside the transaction.
        await (
          await getDb()
        )
          .collection(PRESCRIPTIONS_COLLECTION)
          .updateOne({ _id: order.rxId! }, { $set: { status: "rejected" } });
      }
      return applyTransition({
        order,
        event: { type: "confirm" },
        by: "staff",
        actor: STAFF,
        now: clock.now(),
        session,
      });
    });
    // The lock write conflicted with the revocation, so the driver ran the callback again, and
    // that run read the revoked Rx.
    expect(attempts).toBe(2);
    expect(res).toEqual({ ok: false, error: "rx_not_valid" });
    expect((await reread(order)).statusHistory).toEqual([]);
    expect(await auditCount()).toBe(0);
  });

  it("a revocation that arrives after the lock waits, and applies after the confirm commits", async () => {
    // The order Phase D must handle: the order is confirmed, then its Rx is revoked. Each step is
    // read from the database, not from timing: the commit's and the revocation's replies can be
    // released together, so the order their promises resolve in is not the order they committed.
    const order = await seedOrder();
    const db = await getDb();
    // The Rx's changes in commit order; tryNext() opens the stream before any write.
    const rxChanges = db
      .collection<RxDoc>(PRESCRIPTIONS_COLLECTION)
      .watch([{ $match: { "documentKey._id": order.rxId } }]);
    try {
      await rxChanges.tryNext();
      let revocation: Promise<unknown> | undefined;
      let confirmSession: ClientSession["id"];
      let attempts = 0;
      const res = await withTransaction(async (session) => {
        attempts += 1;
        // A retry would mean the revocation won the conflict: fail here, not on a wait below.
        expect(attempts).toBe(1);
        confirmSession = session.id;
        const r = await applyTransition({
          order,
          event: { type: "confirm" },
          by: "staff",
          actor: STAFF,
          now: clock.now(),
          session,
        });
        // The Rx is locked by this open transaction: the revocation, outside it, must wait.
        revocation ??= db
          .collection<RxDoc>(PRESCRIPTIONS_COLLECTION)
          .updateOne({ _id: order.rxId! }, { $set: { status: "rejected" } });
        // It has reached the server and is retrying against the lock...
        await vi.waitFor(
          async () => expect(await rxWritesInConflict(order.rxId!)).toBeGreaterThan(0),
          { timeout: 10_000, interval: 10 },
        );
        // ...and has not applied: outside the transaction the Rx still reads approved.
        expect((await rxDoc(order)).status).toBe("approved");
        return r;
      });
      await revocation;
      // The confirm ran once: the revocation never won the conflict.
      expect(attempts).toBe(1);
      expect(res.ok).toBe(true);
      // In commit order: the confirm's lock, in its transaction, then the revocation, outside any.
      const committed = [];
      for (let n = 0; n < 2; n++) {
        const c = await rxChanges.next();
        if (c.operationType !== "update")
          throw new Error(`unexpected ${c.operationType} of the Rx`);
        committed.push({
          lsid: c.lsid?.id,
          fields: Object.keys(c.updateDescription.updatedFields ?? {}),
        });
      }
      expect(committed).toEqual([
        { lsid: confirmSession!.id, fields: ["lockRev"] },
        { lsid: undefined, fields: ["status"] },
      ]);
      expect((await reread(order)).status).toBe("confirmed");
      expect(await rxDoc(order)).toMatchObject({ status: "rejected", lockRev: 1 });
    } finally {
      await rxChanges.close();
    }
  });
});

describe("a caller's session", () => {
  it("is refused when it has no open transaction, before any write", async () => {
    const order = await seedOrder();
    const session = (await getMongoClient()).startSession();
    try {
      await expect(
        applyTransition({
          order,
          event: { type: "confirm" },
          by: "staff",
          actor: STAFF,
          now: clock.now(),
          session,
        }),
      ).rejects.toThrow(/no open transaction/);
    } finally {
      await session.endSession();
    }
    expect(await reread(order)).toEqual(order);
  });

  it("is joined: the change aborts with the caller's transaction", async () => {
    const order = await seedOrder();
    await expect(
      withTransaction(async (session) => {
        const res = await applyTransition({
          order,
          event: { type: "confirm" },
          by: "staff",
          actor: STAFF,
          now: clock.now(),
          session,
        });
        expect(res.ok).toBe(true);
        throw new Error("caller aborts");
      }),
    ).rejects.toThrow("caller aborts");
    expect(await reread(order)).toEqual(order);
    expect(await auditCount()).toBe(0);
    expect((await rxDoc(order)).lockRev).toBeUndefined();
  });
});
