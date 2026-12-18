import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as AUDIT_ROUTE } from "@/app/api/admin/audit/route";
import { GET as STAFF_ROUTE } from "@/app/api/admin/staff/route";
import { listAudit } from "@/server/admin/audit-view";
import { appendAudit, type AuditEntry } from "@/server/audit";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION, type UserDoc } from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { resetDepsForTests } from "@/server/deps";
import { ORDERS_COLLECTION } from "@/server/orders/orders";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { getReq } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder } from "../helpers/orders";
import { seedStaff } from "../helpers/staff";

/** The audit trail and the staff list for the admin pages (Task D21). */
const AUDIT = "audit_logs";
const PHONE = "+919812345678";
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
  clock = installClock("2026-12-15T05:00:00Z");
  await clearCollections(
    AUDIT,
    ORDERS_COLLECTION,
    USERS_COLLECTION,
    SESSIONS_COLLECTION,
    RATE_LIMITS_COLLECTION,
  );
});

const at = (min: number) => new Date(clock.now().getTime() + min * 60_000);
const SYSTEM = { type: "system" } as const;
const userActor = (u: UserDoc) => ({ type: "user", userId: u._id, role: u.role }) as never;
const add = (e: AuditEntry) => appendAudit(e);
const asAdmin = async () => (await seedStaff("admin")).cookie;

describe("listAudit", () => {
  it("filtering by an order's id lists its rows newest first, with the order number as label", async () => {
    const order = await seedOrder();
    const id = order._id.toHexString();
    const target = { type: "order", id };
    await add({ at: at(1), action: "order.view", actor: SYSTEM, target });
    await add({
      at: at(2),
      action: "order.status",
      actor: SYSTEM,
      target,
      meta: { to: "confirmed" },
    });
    await add({ at: at(3), action: "refund.requested", actor: SYSTEM, target });
    await add({
      at: at(4),
      action: "order.view",
      actor: SYSTEM,
      target: { type: "order", id: "f".repeat(24) },
    });
    const res = await listAudit({ targetType: "order", targetId: id });
    expect(res.rows.map((r) => r.action)).toEqual([
      "refund.requested",
      "order.status",
      "order.view",
    ]);
    expect(res.rows[0]!.target).toEqual({ type: "order", id, label: order.number });
    expect(res.next).toBeNull();
  });

  it("names a staff actor, labels a product by its slug and never a person", async () => {
    const staff = await seedStaff("operations");
    await add({
      at: at(1),
      action: "product.update",
      actor: userActor(staff.user),
      target: { type: "product", id: "sacuwin-100" },
    });
    const [row] = (await listAudit({ action: "product.update" })).rows;
    expect(row!.actor).toEqual({ name: staff.user.staff!.displayName, role: "operations" });
    expect(row!.target.label).toBe("sacuwin-100");
  });

  it("shows who captured a payment on the paired order.status row (system actor)", async () => {
    const staff = await seedStaff("operations");
    const order = await seedOrder();
    const target = { type: "order", id: order._id.toHexString() };
    await add({
      at: at(1),
      action: "order.status",
      actor: SYSTEM,
      target,
      meta: { to: "placed", by: "system" },
    });
    await add({
      at: at(1),
      action: "payment.paid",
      actor: userActor(staff.user),
      target,
      meta: { source: "staff", amountPaise: 100 },
    });
    // Another order.status row, not paired with a capture, stays the system.
    await add({
      at: at(2),
      action: "order.status",
      actor: SYSTEM,
      target,
      meta: { to: "confirmed" },
    });
    const rows = (
      await listAudit({ targetType: "order", targetId: target.id, action: "order.status" })
    ).rows;
    expect(rows[0]!.actor).toBe("system");
    expect(rows[1]!.actor).toEqual({ name: staff.user.staff!.displayName, role: "operations" });
    expect(rows[1]!.via).toBe("payment.paid");
    expect(rows[0]!.via).toBeUndefined();
  });

  it("pairs only the placed row: a rejected-Rx hold written at the same instant stays System", async () => {
    const staff = await seedStaff("operations");
    const order = await seedOrder();
    const target = { type: "order", id: order._id.toHexString() };
    await add({
      at: at(1),
      action: "order.status",
      actor: SYSTEM,
      target,
      meta: { from: "pending_payment", to: "placed", by: "system" },
    });
    await add({
      at: at(1),
      action: "order.status",
      actor: SYSTEM,
      target,
      meta: { from: "placed", to: "on_hold", by: "system" },
    });
    await add({
      at: at(1),
      action: "payment.paid",
      actor: userActor(staff.user),
      target,
      meta: { source: "staff", amountPaise: 100 },
    });
    const rows = (
      await listAudit({ targetType: "order", targetId: target.id, action: "order.status" })
    ).rows;
    const by = (to: string) => rows.find((r) => r.meta.to === to)!;
    expect(by("placed").actor).toEqual({ name: staff.user.staff!.displayName, role: "operations" });
    expect(by("on_hold").actor).toBe("system");
  });

  // D24 Minor 8 (D21 N2): the cursor is `<atMs>.<idHex>`, the sort key of the last row, so a page
  // is always 50 rows and an instant shared by many rows (reconcile writes a run's rows at one
  // `now`) is split across pages without a row lost or repeated.
  const cursorOf = (row: { at: string; id: string }) => `${Date.parse(row.at)}.${row.id}`;
  const readAll = async (f: Parameters<typeof listAudit>[0]) => {
    const pages = [await listAudit(f)];
    while (pages.at(-1)!.next) pages.push(await listAudit({ ...f, before: pages.at(-1)!.next! }));
    return pages;
  };

  it("splits an instant that straddles the boundary by `_id`, so a cursor drops none", async () => {
    // 49 distinct instants, then 3 rows at one instant (rows 50 to 52), then 8 older ones.
    for (let i = 0; i < 49; i++)
      await add({ at: at(100 - i), action: "auth.login", actor: SYSTEM });
    for (let i = 0; i < 3; i++) await add({ at: at(10), action: "auth.login", actor: SYSTEM });
    for (let i = 0; i < 8; i++) await add({ at: at(i), action: "auth.login", actor: SYSTEM });
    const first = await listAudit({});
    expect(first.rows).toHaveLength(50);
    expect(first.next).toBe(cursorOf(first.rows.at(-1)!));
    const second = await listAudit({ before: first.next! });
    expect(second.rows).toHaveLength(10);
    expect(second.next).toBeNull();
    expect(new Set([...first.rows, ...second.rows].map((r) => r.id)).size).toBe(60);
  });

  it("splits a tied instant across pages of a filtered read too, newest `_id` first", async () => {
    // Other actions interleave, so the filtered read (on `action_at`) is the one under test.
    for (let i = 0; i < 49; i++) {
      await add({ at: at(100 - i), action: "auth.login", actor: SYSTEM });
      await add({ at: at(100 - i), action: "auth.logout", actor: SYSTEM });
    }
    for (let i = 0; i < 3; i++) await add({ at: at(10), action: "auth.login", actor: SYSTEM });
    for (let i = 0; i < 8; i++) await add({ at: at(i), action: "auth.login", actor: SYSTEM });
    const pages = await readAll({ action: "auth.login" });
    expect(pages.map((p) => p.rows.length)).toEqual([50, 10]);
    const rows = pages.flatMap((p) => p.rows);
    expect(rows.every((r) => r.action === "auth.login")).toBe(true);
    const tied = rows.filter((r) => r.at === at(10).toISOString()).map((r) => r.id);
    expect(tied).toHaveLength(3);
    expect(tied).toEqual([...tied].sort().reverse());
    expect(new Set(rows.map((r) => r.id)).size).toBe(60);
  });

  it.each([{}, { action: "order.status" as const }, { targetType: "order" as const }])(
    "keeps every page at 50 rows when 130 rows share one instant (%o)",
    async (f) => {
      const target = { type: "order", id: new ObjectId().toHexString() };
      for (let i = 0; i < 130; i++)
        await add({ at: at(5), action: "order.status", actor: SYSTEM, target, meta: { i } });
      for (let i = 0; i < 4; i++)
        await add({ at: at(i), action: "order.status", actor: SYSTEM, target, meta: { i } });
      const pages = await readAll(f);
      expect(pages.map((p) => p.rows.length)).toEqual([50, 50, 34]);
      const ids = pages.flatMap((p) => p.rows.map((r) => r.id));
      expect(new Set(ids).size).toBe(134);
    },
  );

  it("pairs each order's capture with its own staff member when two are captured at one instant", async () => {
    const [a, b] = [await seedStaff("operations"), await seedStaff("admin")];
    const [o1, o2] = [await seedOrder(), await seedOrder()];
    for (const [o, st] of [
      [o1, a],
      [o2, b],
    ] as const) {
      const target = { type: "order", id: o._id.toHexString() };
      await add({
        at: at(1),
        action: "order.status",
        actor: SYSTEM,
        target,
        meta: { from: "pending_payment", to: "placed", by: "system" },
      });
      await add({
        at: at(1),
        action: "payment.paid",
        actor: userActor(st.user),
        target,
        meta: { source: "staff", amountPaise: 1 },
      });
    }
    const rows = (await listAudit({ action: "order.status" })).rows;
    const nameFor = (o: typeof o1) =>
      (rows.find((r) => r.target.id === o._id.toHexString())!.actor as { name: string }).name;
    expect(nameFor(o1)).toBe(a.user.staff!.displayName);
    expect(nameFor(o2)).toBe(b.user.staff!.displayName);
  });

  it("drops a meta value that is not a string, number, boolean or null", async () => {
    await (await getDb()).collection(AUDIT).insertOne({
      at: at(1),
      action: "auth.login",
      actor: SYSTEM,
      meta: { ok: "x", n: 1, flag: true, nothing: null, nested: { a: 1 }, list: [1] },
    });
    const [row] = (await listAudit({})).rows;
    expect(row!.meta).toEqual({ ok: "x", n: 1, flag: true, nothing: null });
  });

  it("pages 50 at a time when no instant straddles the boundary", async () => {
    for (let i = 0; i < 60; i++) await add({ at: at(i), action: "auth.login", actor: SYSTEM });
    const first = await listAudit({});
    expect(first.rows).toHaveLength(50);
    expect((await listAudit({ before: first.next! })).rows).toHaveLength(10);
  });

  it("accepts an order number as the record id, a slug for a product, and an unknown number lists nothing", async () => {
    const order = await seedOrder();
    const target = { type: "order", id: order._id.toHexString() };
    await add({ at: at(1), action: "order.view", actor: SYSTEM, target });
    await add({
      at: at(2),
      action: "product.update",
      actor: SYSTEM,
      target: { type: "product", id: "sacuwin-100" },
    });
    const byNumber = await listAudit({ targetType: "order", targetId: order.number });
    expect(byNumber.rows.map((r) => r.action)).toEqual(["order.view"]);
    expect((await listAudit({ targetType: "order", targetId: "AAR-2611-99999" })).rows).toEqual([]);
    expect((await listAudit({ targetType: "product", targetId: "sacuwin-100" })).rows).toHaveLength(
      1,
    );
  });

  it("labels a customer actor as a customer, not as former staff", async () => {
    await add({
      at: at(1),
      action: "order.place",
      actor: { type: "user", userId: new ObjectId(), role: "customer" },
    });
    await add({
      at: at(2),
      action: "order.view",
      actor: { type: "user", userId: new ObjectId(), role: "operations" },
    });
    const rows = (await listAudit({})).rows;
    expect(rows[1]!.actor).toEqual({ name: null, role: "customer" });
    expect(rows[0]!.actor).toEqual({ name: null, role: "operations" });
  });
});

describe("GET /api/admin/audit", () => {
  it("is for an admin only: operations and pharmacists get 403, nobody signed in 401", async () => {
    for (const role of ["operations", "pharmacist"] as const) {
      const { cookie } = await seedStaff(role);
      expect((await AUDIT_ROUTE(getReq("/api/admin/audit", { cookie }))).status).toBe(403);
    }
    expect((await AUDIT_ROUTE(getReq("/api/admin/audit"))).status).toBe(401);
  });

  it("answers an admin with rows, and a bad filter with 400", async () => {
    const cookie = await asAdmin();
    await add({ at: at(1), action: "auth.login", actor: SYSTEM });
    const ok = await AUDIT_ROUTE(getReq("/api/admin/audit?action=auth.login", { cookie }));
    expect(ok.status).toBe(200);
    expect((await ok.json()).rows).toHaveLength(1);
    for (const q of [
      "action=nope",
      "targetType=nope",
      "before=yesterday",
      "before=2026-12-01T00:00:00.000Z", // a time alone is no longer a cursor
      "extra=1",
      "targetId=" + "a".repeat(24), // an id without a record type
      "targetType=user&targetId=nope", // not an ObjectId
      "targetType=product&targetId=Not%20A%20Slug",
    ])
      expect((await AUDIT_ROUTE(getReq(`/api/admin/audit?${q}`, { cookie }))).status).toBe(400);
  });

  it("carries no phone or email, even when the order's customer has both", async () => {
    const cookie = await asAdmin();
    const order = await seedOrder();
    await (await getDb()).collection(USERS_COLLECTION).insertOne({
      _id: new ObjectId(),
      phone: PHONE,
      email: "x.private@example.com",
      role: "customer",
    });
    await add({
      at: at(1),
      action: "order.view",
      actor: SYSTEM,
      target: { type: "order", id: order._id.toHexString() },
    });
    const body = await (await AUDIT_ROUTE(getReq("/api/admin/audit", { cookie }))).text();
    expect(body).not.toContain(PHONE);
    expect(body).not.toContain("private@example.com");
    expect(body).not.toContain(order.address.mobile);
  });
});

describe("GET /api/admin/staff", () => {
  it("lists staff without a phone or email, for an admin only", async () => {
    const cookie = await asAdmin();
    const res = await STAFF_ROUTE(getReq("/api/admin/staff", { cookie }));
    expect(res.status).toBe(200);
    const text = await res.text();
    const { rows } = JSON.parse(text) as { rows: Record<string, unknown>[] };
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]!).sort()).toEqual(
      ["displayName", "id", "lastLoginAt", "pharmacistRegNo", "role", "status"].sort(),
    );
    expect(text).not.toMatch(/\+91\d{10}/);
    const ops = (await seedStaff("operations")).cookie;
    expect((await STAFF_ROUTE(getReq("/api/admin/staff", { cookie: ops }))).status).toBe(403);
  });
});
