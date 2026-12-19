import { ObjectId } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as QUEUE } from "@/app/api/admin/prescriptions/route";
import { POST as DECISION } from "@/app/api/admin/prescriptions/[id]/decision/route";
import { GET as FILE, HEAD } from "@/app/api/admin/prescriptions/[id]/file/route";
import { GET as DETAIL } from "@/app/api/admin/prescriptions/[id]/route";
import { listRxQueue } from "@/server/admin/rx-queue";
import { SESSIONS_COLLECTION } from "@/server/auth/sessions";
import { USERS_COLLECTION } from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import { ensureIndexes } from "@/server/db/indexes";
import "@/server/db/register-all.ts";
import { getDeps, resetDepsForTests, setDepsForTests } from "@/server/deps";
import { NOTIFICATIONS_COLLECTION } from "@/server/notifications/outbox";
import { ORDERS_COLLECTION } from "@/server/orders/orders";
import { PRESCRIPTIONS_COLLECTION, type RxDoc } from "@/server/prescriptions/prescriptions";
import { createFileStore } from "@/server/providers/file-store";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { getReq, jsonPost } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { seedOrder, seedRx } from "../helpers/orders";
import { seedStaff } from "../helpers/staff";

/** The staff prescription routes (Task D5): queue, detail, decision and the audited file stream. */
const AUDIT = "audit_logs";
const PATIENT = "Zed Patient Unique";
const DAY = 86_400_000;
const idCtx = (id: string) => ({ params: Promise.resolve({ id }) });
let clock: ReturnType<typeof installClock>;
let logs: ReturnType<typeof vi.spyOn>[] = [];

beforeAll(async () => {
  await startMemoryReplSet();
  await ensureIndexes(await getDb());
}, 120_000);
afterAll(async () => {
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  resetDepsForTests();
  setDepsForTests({ files: createFileStore({ FILE_STORE: "memory" } as never) });
  clock = installClock("2026-11-29T05:00:00Z");
  await clearCollections(
    ORDERS_COLLECTION,
    PRESCRIPTIONS_COLLECTION,
    NOTIFICATIONS_COLLECTION,
    USERS_COLLECTION,
    SESSIONS_COLLECTION,
    RATE_LIMITS_COLLECTION,
    AUDIT,
  );
  logs = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );
});
afterEach(() => {
  const logged = JSON.stringify(logs.flatMap((s) => s.mock.calls));
  vi.restoreAllMocks();
  expect(logged).not.toContain(PATIENT);
});

const hex = (id: ObjectId) => id.toHexString();
const pending = (o: Partial<RxDoc> = {}) =>
  seedRx(new ObjectId(), { status: "pending", rxDate: null, patientName: PATIENT, ...o });
const queueReq = (qs: string, cookie?: string) =>
  QUEUE(getReq(`/api/admin/prescriptions${qs}`, cookie ? { cookie } : {}));
const detailReq = (id: string, cookie?: string) =>
  DETAIL(getReq(`/api/admin/prescriptions/${id}`, cookie ? { cookie } : {}), idCtx(id));
const decideReq = (id: string, body: unknown, cookie?: string, origin?: string | null) =>
  DECISION(
    jsonPost(`/api/admin/prescriptions/${id}/decision`, body, {
      ...(cookie ? { cookie } : {}),
      ...(origin === undefined ? {} : { origin }),
    }),
    idCtx(id),
  );
const fileReq = (id: string, cookie?: string) =>
  FILE(getReq(`/api/admin/prescriptions/${id}/file`, cookie ? { cookie } : {}), idCtx(id));
const APPROVE = {
  decision: "approve",
  from: "pending",
  doctorName: "Dr Meera Iyer",
  doctorRegNo: "KMC/55555",
  rxDate: "2026-11-20",
  attested: true,
};
const audits = async (action: string) =>
  (await getDb()).collection(AUDIT).find({ action }).toArray();

describe("GET /api/admin/prescriptions", () => {
  it("lists pending Rx oldest first with each linked order's itemsLabel, and pages by cursor", async () => {
    const { cookie } = await seedStaff("pharmacist");
    const t = clock.now().getTime();
    const [a, b, c] = [
      await pending({ createdAt: new Date(t - 3 * DAY) }),
      await pending({ createdAt: new Date(t - 2 * DAY) }),
      await pending({ createdAt: new Date(t - 1 * DAY) }),
    ] as [RxDoc, RxDoc, RxDoc];
    await seedOrder({ rxId: a._id, userId: a.userId, status: "pending_payment" });

    const res = await queueReq("?status=pending&limit=2", cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const page1 = await res.json();
    expect(page1.rows.map((r: { id: string }) => r.id)).toEqual([hex(a._id), hex(b._id)]);
    expect(page1.next).toBe(hex(b._id));
    expect(page1.rows[0]).toMatchObject({
      patientName: PATIENT,
      kind: "image",
      pages: 1,
      status: "pending",
      orders: [
        { status: "pending_payment", itemsLabel: "Sacuwin 100 × 2 (6 strips)", method: "cod" },
      ],
    });
    expect(page1.rows[0].orders[0].number).toMatch(/^AAR-/);
    expect(page1.rows[1].orders).toEqual([]);

    const page2 = await (
      await queueReq(`?status=pending&limit=2&after=${page1.next}`, cookie)
    ).json();
    expect(page2.rows.map((r: { id: string }) => r.id)).toEqual([hex(c._id)]);
    expect(page2.next).toBeNull();
  });

  it("lists decided Rx newest decision first, and flags a placed order on an approved Rx", async () => {
    const { cookie } = await seedStaff("pharmacist");
    const t = clock.now().getTime();
    const review = (days: number) =>
      ({
        kind: "approved",
        by: "u",
        byName: "P",
        pharmacistRegNo: "R1",
        attested: true,
        at: new Date(t - days * DAY),
        doctorName: "Dr X",
        doctorRegNo: "K1",
      }) as const;
    const old = await seedRx(new ObjectId(), {
      review: review(5),
      createdAt: new Date(t - 1 * DAY),
    });
    const recent = await seedRx(new ObjectId(), {
      review: review(1),
      createdAt: new Date(t - 9 * DAY),
    });
    await seedOrder({ rxId: recent._id, userId: recent.userId, status: "placed" });
    await seedRx(new ObjectId(), { status: "pending", rxDate: null });

    const body = await (await queueReq("?status=approved", cookie)).json();
    expect(body.rows.map((r: { id: string }) => r.id)).toEqual([hex(recent._id), hex(old._id)]);
    expect(body.rows[0].orders[0]).toMatchObject({ status: "placed", needsConfirm: true });
  });

  it("pages a decided tab by an opaque cursor, and a revoke before Load more ends nothing (D24 I3)", async () => {
    const { cookie } = await seedStaff("pharmacist");
    const t = clock.now().getTime();
    const approved = (days: number) =>
      seedRx(new ObjectId(), {
        review: {
          kind: "approved",
          by: "u",
          byName: "P",
          pharmacistRegNo: "R1",
          attested: true,
          at: new Date(t - days * DAY),
          doctorName: "Dr X",
          doctorRegNo: "K1",
        },
      });
    const [a, b, c] = [await approved(1), await approved(2), await approved(3)];
    const page1 = await (await queueReq("?status=approved&limit=2", cookie)).json();
    expect(page1.rows.map((r: { id: string }) => r.id)).toEqual([hex(a._id), hex(b._id)]);
    expect(page1.next).toBe(`${t - 2 * DAY}.${hex(b._id)}`);
    // The pharmacist revokes the last row they can see, then loads more.
    const revoked = await decideReq(
      hex(b._id),
      { decision: "reject", from: "approved", reason: "unreadable" },
      cookie,
    );
    expect(revoked.status).toBe(200);
    const page2 = await (
      await queueReq(`?status=approved&limit=2&after=${page1.next}`, cookie)
    ).json();
    expect(page2).toEqual({ rows: [expect.objectContaining({ id: hex(c._id) })], next: null });
  });

  it("refuses an id cursor on a decided tab, and a timed cursor on the pending tab, with 400 invalid_cursor", async () => {
    const { cookie } = await seedStaff("pharmacist");
    const bad = async (qs: string) => {
      const res = await queueReq(qs, cookie);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_cursor" });
    };
    await bad(`?status=approved&after=${hex(new ObjectId())}`);
    await bad(`?status=rejected&after=12x.${hex(new ObjectId())}`);
    await bad(`?status=pending&after=1.${hex(new ObjectId())}`);
  });

  it("keeps paging when the last row of a page was decided meanwhile", async () => {
    const { cookie } = await seedStaff("pharmacist");
    const [a, b] = [
      await pending({ createdAt: new Date(1) }),
      await pending({ createdAt: new Date(2) }),
    ];
    await decideReq(
      hex(a!._id),
      { decision: "reject", from: "pending", reason: "unreadable" },
      cookie,
    );
    const page = await (await queueReq(`?status=pending&after=${hex(a!._id)}`, cookie)).json();
    expect(page.rows.map((r: { id: string }) => r.id)).toEqual([hex(b!._id)]);
  });

  it("refuses a bad status or cursor with 400", async () => {
    const { cookie } = await seedStaff("pharmacist");
    expect((await queueReq("?status=all", cookie)).status).toBe(400);
    expect((await queueReq("?status=pending&after=zz", cookie)).status).toBe(400);
    expect((await queueReq("", cookie)).status).toBe(400);
  });

  it("returns an empty page for a cursor that no longer exists", async () => {
    const { cookie } = await seedStaff("pharmacist");
    await pending();
    const res = await queueReq(`?status=pending&after=${hex(new ObjectId())}`, cookie);
    expect(await res.json()).toEqual({ rows: [], next: null });
    expect(await listRxQueue({ status: "pending" })).toMatchObject({ rows: [expect.anything()] });
  });
});

describe("staff access", () => {
  it("answers 403 to operations on all four routes and 401 without a session", async () => {
    const ops = await seedStaff("operations");
    const rx = await pending();
    const id = hex(rx._id);
    for (const res of [
      await queueReq("?status=pending", ops.cookie),
      await detailReq(id, ops.cookie),
      await decideReq(id, APPROVE, ops.cookie),
      await fileReq(id, ops.cookie),
    ]) {
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "forbidden" });
    }
    expect((await queueReq("?status=pending")).status).toBe(401);
    expect(await audits("rx.view")).toHaveLength(0);
  });

  it("lets a pharmacist without a registration number read, but not decide", async () => {
    const { cookie } = await seedStaff("pharmacist", { regNo: null });
    const rx = await pending();
    expect((await queueReq("?status=pending", cookie)).status).toBe(200);
    expect((await detailReq(hex(rx._id), cookie)).status).toBe(200);
    const res = await decideReq(hex(rx._id), APPROVE, cookie);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "pharmacist_reg_required" });
    expect(
      (await (await getDb()).collection(PRESCRIPTIONS_COLLECTION).findOne({ _id: rx._id }))!.status,
    ).toBe("pending");
  });
});

describe("GET /api/admin/prescriptions/[id]", () => {
  it("returns the staff view with review, IST days and the order lines", async () => {
    const { cookie } = await seedStaff("pharmacist");
    const rx = await pending();
    const order = await seedOrder({ rxId: rx._id, userId: rx.userId, status: "placed" });
    const decided = await decideReq(hex(rx._id), APPROVE, cookie);
    expect(decided.status).toBe(200);

    const view = await (await detailReq(hex(rx._id), cookie)).json();
    expect(view).toMatchObject({
      id: hex(rx._id),
      patientName: PATIENT,
      status: "approved",
      rxDateDay: "2026-11-20",
      validUntilDay: "2027-05-19",
      review: { kind: "approved", doctorName: "Dr Meera Iyer", doctorRegNo: "KMC/55555" },
      orders: [
        {
          number: order.number,
          status: "confirmed",
          lines: [{ name: "Sacuwin 100", qty: 2 }],
        },
      ],
    });
    expect(view.review.byName).toMatch(/^Staff /);
    expect(view.orders[0].lines[0]).toMatchObject({
      packLabel: "Strip of 14 tablets",
      stripsPerPack: order.lines[0]!.stripsPerPack,
    });
  });

  it("404s a malformed or unknown id with the same body", async () => {
    const { cookie } = await seedStaff("pharmacist");
    const a = await detailReq("nope", cookie);
    const b = await detailReq(hex(new ObjectId()), cookie);
    expect([a.status, b.status]).toEqual([404, 404]);
    expect(await a.json()).toEqual(await b.json());
  });
});

describe("POST /api/admin/prescriptions/[id]/decision", () => {
  it("approves through the route: 200 with the cascade, the audit row and the Rx written", async () => {
    const { cookie, user } = await seedStaff("pharmacist");
    const rx = await pending();
    const order = await seedOrder({ rxId: rx._id, userId: rx.userId, status: "placed" });
    const res = await decideReq(hex(rx._id), APPROVE, cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "approved",
      revoked: false,
      cascade: { moved: [{ number: order.number, to: "confirmed" }], untouched: [] },
    });
    const rows = await audits("rx.approve");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor: { userId: user._id, role: "pharmacist" } });
  });

  it("rejects without an Origin header, before any write", async () => {
    const { cookie } = await seedStaff("pharmacist");
    const rx = await pending();
    const res = await decideReq(hex(rx._id), APPROVE, cookie, null);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "bad_origin" });
    expect(await audits("rx.approve")).toHaveLength(0);
  });

  it("answers 409 decision_conflict for a second decision, 404 for an unknown Rx, 400 for a refusal", async () => {
    const { cookie } = await seedStaff("pharmacist");
    const rx = await pending();
    expect(
      (
        await decideReq(
          hex(rx._id),
          { decision: "reject", from: "pending", reason: "unreadable" },
          cookie,
        )
      ).status,
    ).toBe(200);
    const again = await decideReq(hex(rx._id), APPROVE, cookie);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "decision_conflict" });
    expect((await decideReq(hex(new ObjectId()), APPROVE, cookie)).status).toBe(404);
    expect((await decideReq("nope", APPROVE, cookie)).status).toBe(404);
    const fresh = await pending();
    const future = await decideReq(hex(fresh._id), { ...APPROVE, rxDate: "2026-12-30" }, cookie);
    expect(future.status).toBe(400);
    expect(await future.json()).toEqual({ error: "rx_date_in_future" });
    expect((await decideReq(hex(fresh._id), { decision: "approve" }, cookie)).status).toBe(400);
  });

  it("cancels a rejected Rx's waiting order with the cascade's reason", async () => {
    const { cookie } = await seedStaff("pharmacist");
    const rx = await pending();
    await seedOrder({ rxId: rx._id, userId: rx.userId, status: "placed" });
    const res = await decideReq(
      hex(rx._id),
      { decision: "reject", from: "pending", reason: "unreadable" },
      cookie,
    );
    expect((await res.json()).cascade.moved[0]).toMatchObject({ to: "cancelled", refund: null });
    const o = await (await getDb()).collection(ORDERS_COLLECTION).findOne({ rxId: rx._id });
    expect(o!.cancel).toEqual({ reason: "prescription_rejected", note: null, by: "staff" });
  });

  it("answers an unknown commit as a retryable 503 and never a refusal", async () => {
    const { cookie } = await seedStaff("pharmacist");
    const rx = await pending();
    const mongo = await import("mongodb");
    const err = new mongo.MongoError("commit unknown");
    err.addErrorLabel("UnknownTransactionCommitResult");
    const tx = await import("@/server/db/transaction");
    const spy = vi.spyOn(tx, "withTransaction").mockRejectedValueOnce(err);
    const res = await decideReq(hex(rx._id), APPROVE, cookie);
    spy.mockRestore();
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBeTruthy();
    expect(await res.json()).toMatchObject({ error: "decision_unconfirmed", retryable: true });
    // A retry then reads the committed outcome instead of deciding twice.
    expect((await decideReq(hex(rx._id), APPROVE, cookie)).status).toBe(200);
    expect(await audits("rx.approve")).toHaveLength(1);
  });
});

describe("GET /api/admin/prescriptions/[id]/file", () => {
  const PDF = new TextEncoder().encode("%PDF-1.4 fake");
  async function withFile(o: Partial<RxDoc["file"]> = {}) {
    const rx = await seedRx(new ObjectId(), {
      status: "pending",
      file: {
        key: `rx/test/${new ObjectId().toHexString()}.pdf`,
        contentType: "application/pdf",
        kind: "pdf",
        pages: 1,
        bytes: PDF.byteLength,
        sha256: "0".repeat(64),
        ...o,
      },
    });
    await getDeps().files.put(rx.file.key, PDF, rx.file.contentType);
    return rx;
  }

  it("streams the file to a pharmacist with the locked-down headers and one audit row", async () => {
    const { cookie, user } = await seedStaff("pharmacist");
    const rx = await withFile();
    const res = await fileReq(hex(rx._id), cookie);
    expect(res.status).toBe(200);
    expect(Object.fromEntries(res.headers)).toMatchObject({
      "content-type": "application/pdf",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "content-disposition": 'inline; filename="prescription.pdf"',
      "cross-origin-resource-policy": "same-origin",
      "referrer-policy": "no-referrer",
    });
    expect(res.headers.get("content-security-policy")).toMatch(/^sandbox/);
    expect(res.headers.get("content-length")).toBe(String(PDF.byteLength));
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PDF);
    expect(await audits("rx.view")).toEqual([
      expect.objectContaining({
        actor: { type: "user", userId: user._id, role: "pharmacist" },
        target: { type: "prescription", id: hex(rx._id) },
        meta: { via: "admin" },
      }),
    ]);
  });

  it("serves an admin too", async () => {
    const { cookie } = await seedStaff("admin");
    const rx = await withFile();
    expect((await fileReq(hex(rx._id), cookie)).status).toBe(200);
  });

  it("answers the same 404 for a malformed id, a missing record and a missing file, with no audit row", async () => {
    const { cookie } = await seedStaff("pharmacist");
    const gone = await seedRx(new ObjectId(), { status: "pending" }); // record, no stored file
    const bodies = [];
    for (const id of ["nope", hex(new ObjectId()), hex(gone._id)]) {
      const res = await fileReq(id, cookie);
      expect(res.status).toBe(404);
      bodies.push(await res.text());
    }
    expect(new Set(bodies).size).toBe(1);
    expect(await audits("rx.view")).toHaveLength(0);
  });

  it("fails closed: an audit insert that fails is a 500 with no file bytes", async () => {
    const { cookie } = await seedStaff("pharmacist");
    const rx = await withFile();
    const col = (await getDb()).collection(AUDIT);
    const spy = vi
      .spyOn(Object.getPrototypeOf(col), "insertOne")
      .mockRejectedValue(new Error("down"));
    const res = await fileReq(hex(rx._id), cookie);
    spy.mockRestore();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "internal_error" });
  });

  it("rate-limits staff reads at 600 an hour and refuses HEAD", async () => {
    const { cookie, user } = await seedStaff("pharmacist");
    const rx = await withFile();
    await (await getDb()).collection(RATE_LIMITS_COLLECTION).deleteMany({});
    const { hitRateLimit } = await import("@/server/security/rate-limit");
    for (let i = 0; i < 600; i++) {
      await hitRateLimit({
        key: `rx-file:staff:${hex(user._id)}`,
        limit: 600,
        windowMs: 3_600_000,
        now: clock.now(),
      });
    }
    const res = await fileReq(hex(rx._id), cookie);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBeTruthy();
    expect(HEAD().status).toBe(405);
  });
});
