import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/account/privacy/export/route";
import { addAddress } from "@/server/account/addresses";
import { appendAudit } from "@/server/audit";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { CARTS_COLLECTION } from "@/server/cart/carts";
import { getDb } from "@/server/db/client";
import "@/server/db/register-all";
import { resetDepsForTests } from "@/server/deps";
import { NOTIFICATIONS_COLLECTION } from "@/server/notifications/outbox";
import { ORDERS_COLLECTION, type OrderDoc } from "@/server/orders/orders";
import { buildExport, EXPORT_MAX_RECORDS } from "@/server/privacy/export";
import { PRESCRIPTIONS_COLLECTION } from "@/server/prescriptions/prescriptions";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { getReq } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedNotification } from "../helpers/notify";
import { seedAddress, seedOrder, seedRx } from "../helpers/orders";
import { signedIn } from "../helpers/session";

// appendAudit runs for real unless a test makes it fail once (fail closed: no audit row, no bytes).
vi.mock("@/server/audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/audit")>();
  return { ...actual, appendAudit: vi.fn(actual.appendAudit) };
});

let clock: ReturnType<typeof installClock>;
const URL_PATH = "/api/account/privacy/export";
const get = (cookie?: string) => GET(getReq(URL_PATH, { cookie }));

beforeAll(async () => {
  await startMemoryReplSet();
}, 120_000);
afterAll(async () => {
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  clock = installClock("2026-12-01T20:00:00Z"); // 2026-12-02 01:30 IST
  vi.spyOn(console, "error").mockImplementation(() => {});
  await clearCollections(
    USERS_COLLECTION,
    SESSIONS_COLLECTION,
    RATE_LIMITS_COLLECTION,
    ORDERS_COLLECTION,
    PRESCRIPTIONS_COLLECTION,
    CARTS_COLLECTION,
    NOTIFICATIONS_COLLECTION,
    "audit_logs",
  );
});

/** A user with two addresses, a placed order, a rejected Rx with a note, a cart and a notification. */
async function seedMember() {
  const { user, cookie } = await signedIn();
  await seedAddress(user._id);
  await addAddress(
    user._id,
    {
      name: "Asha Rao",
      mobile: "9876543210",
      line1: "12 Second Lane",
      line2: "Andheri",
      pincode: "400053",
      city: "Mumbai",
      state: "Maharashtra",
      makeDefault: false,
    },
    clock.now(),
  );
  const rx = await seedRx(user._id, {
    status: "rejected",
    review: {
      kind: "rejected",
      by: new ObjectId().toHexString(),
      byName: "Dr Secret Reviewer",
      pharmacistRegNo: "REG-12345",
      at: clock.now(),
      reason: "unreadable",
      note: "Please upload a clearer photo",
      revoked: false,
    },
    rxDate: null,
  });
  const order = await seedOrder({
    userId: user._id,
    rxId: rx._id,
    statusHistory: [{ from: "placed", to: "confirmed", at: clock.now(), by: "staff" }],
  });
  const db = await getDb();
  await db.collection(CARTS_COLLECTION).insertOne({
    _id: user._id,
    lines: [{ slug: "sacuwin-100", qty: 3 }],
    rev: 4,
    createdAt: clock.now(),
    updatedAt: clock.now(),
  });
  await seedNotification(clock.now(), { userId: user._id, orderId: order._id });
  return { user, cookie, rx, order };
}

describe("GET /api/account/privacy/export", () => {
  it("exports a return's status, reason and report time, never the staff note or ids", async () => {
    const { cookie, order } = await seedMember();
    const staffId = new ObjectId();
    await (await getDb()).collection<OrderDoc>(ORDERS_COLLECTION).updateOne(
      { _id: order._id },
      {
        $set: {
          return: {
            reason: "damaged",
            reportedAt: new Date("2026-12-01T19:00:00Z"),
            openedAt: new Date("2026-12-01T19:30:00Z"),
            openedBy: staffId,
            status: "approved",
            decidedAt: new Date("2026-12-01T19:45:00Z"),
            decidedBy: staffId,
            settlement: "offline",
            note: "STAFF-ONLY-NOTE",
            settledAt: null,
            settledBy: null,
          },
        },
      },
    );
    const text = await (await get(cookie)).text();
    expect(JSON.parse(text).orders[0].return).toEqual({
      status: "approved",
      reason: "damaged",
      requestedAt: "2026-12-01T19:00:00.000Z",
    });
    expect(text).not.toContain("STAFF-ONLY-NOTE");
    expect(text).not.toContain(staffId.toHexString());
  });

  it("answers the caller's own data with the download headers and audits it", async () => {
    const { user, cookie, order, rx } = await seedMember();
    const res = await get(cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("Content-Disposition")).toBe(
      'attachment; filename="aarvion-data-2026-12-02.json"',
    );
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const body = await res.json();
    expect(body.format).toBe("aarvion-export-v1");
    expect(body.exportedAt).toBe("2026-12-01T20:00:00.000Z");
    expect(body.account.id).toBe(user._id.toHexString());
    expect(body.account.phone).toBe(user.phone);
    expect(body.addresses).toHaveLength(2);
    expect(body.orders).toHaveLength(1);
    expect(body.orders[0]).toMatchObject({
      number: order.number,
      status: "placed",
      payment: { method: "cod", status: "pending" },
      return: null,
    });
    expect(body.orders[0].lines[0]).toEqual({
      name: order.lines[0]!.name,
      packLabel: order.lines[0]!.packLabel,
      stripsPerPack: order.lines[0]!.stripsPerPack,
      qty: 2,
      unitPaise: order.lines[0]!.unitPaise,
    });
    expect(body.orders[0].history).toEqual([
      { status: "confirmed", at: "2026-12-01T20:00:00.000Z" },
    ]);
    expect(body.prescriptions).toEqual([
      {
        id: rx._id.toHexString(),
        patientName: "Test Patient",
        status: "rejected",
        rxDate: null,
        validUntil: null,
        uploadedAt: "2026-12-01T20:00:00.000Z",
        kind: "image",
        pages: 1,
        rejection: { reason: "unreadable", note: "Please upload a clearer photo" },
      },
    ]);
    expect(body.cart).toEqual([{ slug: "sacuwin-100", qty: 3 }]);
    expect(body.notifications).toHaveLength(1);
    expect(Object.keys(body.notifications[0]).sort()).toEqual([
      "channel",
      "createdAt",
      "status",
      "type",
    ]);
    const rows = await (
      await getDb()
    )
      .collection("audit_logs")
      .find({ action: "privacy.export" })
      .toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actor).toMatchObject({ type: "user", userId: user._id });
    expect(rows[0]!.meta).toEqual({ orders: 1, prescriptions: 1, addresses: 2 });
  });

  it("holds no staff field, internal field or other user's data", async () => {
    const { cookie } = await seedMember();
    const other = await seedMember();
    await seedOrder({ userId: other.user._id });
    const text = await (await get(cookie)).text();
    for (const banned of [
      "byName",
      "pharmacistRegNo",
      "REG-12345",
      "Dr Secret Reviewer",
      "internalNotes",
      "sha256",
      '"key"',
      "rx/",
      "idempotencyKey",
      "gatewayOrderId",
      "dedupeKey",
      "leaseUntil",
      "toMasked",
      "providerMessageId",
      other.user._id.toHexString(),
      other.order.number,
      other.user.phone!,
    ]) {
      expect(text).not.toContain(banned);
    }
    expect(JSON.parse(text).orders).toHaveLength(1);
  });

  it("exports every order and prescription, not the first 50", async () => {
    const { user, cookie } = await signedIn();
    const rx = await seedRx(user._id);
    for (let i = 0; i < 53; i++) await seedOrder({ userId: user._id, rxId: rx._id });
    for (let i = 0; i < 52; i++) await seedRx(user._id);
    const body = await (await get(cookie)).json();
    expect(body.orders).toHaveLength(53);
    expect(body.prescriptions).toHaveLength(53);
  });

  it("refuses to truncate: more than the cap fails instead of silently stopping", async () => {
    const { user } = await signedIn();
    const rx = await seedRx(user._id);
    expect(EXPORT_MAX_RECORDS).toBeGreaterThan(50);
    const db = await getDb();
    const o = await seedOrder({ userId: user._id, rxId: rx._id });
    const docs = Array.from({ length: EXPORT_MAX_RECORDS }, (_, i) => ({
      ...o,
      _id: new ObjectId(),
      number: `AAR-2611-9${String(i).padStart(5, "0")}`,
      idempotencyKey: new ObjectId().toHexString(),
    }));
    await db.collection(ORDERS_COLLECTION).insertMany(docs as never[]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(buildExport(user._id, clock.now())).rejects.toMatchObject({
      status: 409,
      code: "export_too_large",
    });
    expect(warn.mock.calls.join()).toContain("export too large");
    expect(warn.mock.calls.join()).not.toContain(user.phone!);
  });

  it("refuses a cross-site navigation before it spends an export; same-site, same-origin and none work", async () => {
    const { cookie, user } = await seedMember();
    const withSite = (site: string) =>
      GET(
        new Request(new URL(URL_PATH, "http://localhost:3000"), {
          headers: { cookie, "sec-fetch-site": site, "x-real-ip": "203.0.113.10" },
        }),
      );
    for (let i = 0; i < 6; i++) {
      const res = await withSite("cross-site");
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "cross_site" });
    }
    for (const site of ["same-origin", "same-site", "none"]) {
      expect((await withSite(site)).status).toBe(200);
    }
    const db = await getDb();
    expect(await db.collection("audit_logs").countDocuments({ action: "privacy.export" })).toBe(3);
    expect(
      await db
        .collection(RATE_LIMITS_COLLECTION)
        .countDocuments({ _id: `privacy:export:${user._id.toHexString()}` as never }),
    ).toBe(1);
  });

  it("fails closed when the audit row cannot be written: 500 and no data", async () => {
    const { cookie } = await seedMember();
    vi.mocked(appendAudit).mockRejectedValueOnce(new Error("audit down"));
    const res = await get(cookie);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "internal_error" });
    expect(res.headers.get("Content-Disposition")).toBeNull();
  });

  it("answers 401 signed out, 429 with Retry-After on the sixth call in 24 h", async () => {
    expect((await get()).status).toBe(401);
    const { cookie } = await seedMember();
    for (let i = 0; i < 5; i++) expect((await get(cookie)).status).toBe(200);
    const res = await get(cookie);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(await res.json()).toMatchObject({ error: "rate_limited" });
    clock.advance(24 * 3_600_000 + 1000);
    expect((await get(cookie)).status).toBe(200);
  });

  it("logs nothing personal", async () => {
    const { cookie, user } = await seedMember();
    const spies = (["log", "info", "warn", "error"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    await get(cookie);
    const out = JSON.stringify(spies.flatMap((s) => s.mock.calls));
    expect(out).not.toContain(user.phone!);
    expect(out).not.toContain("Test Patient");
  });
});
