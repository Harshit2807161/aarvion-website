import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as postAddress } from "@/app/api/account/addresses/route";
import { PUT as putMarketing } from "@/app/api/account/consents/marketing/route";
import { GET, PATCH } from "@/app/api/account/profile/route";
import { appendAudit } from "@/server/audit";
import { SESSION_COOKIE } from "@/server/auth/cookie";
import type { Identifier } from "@/server/auth/identifier";
import { SESSIONS_COLLECTION, createSession } from "@/server/auth/sessions";
import {
  USERS_COLLECTION,
  findOrCreateUserByIdentifier,
  type UserConsents,
} from "@/server/auth/users";
import { getDb } from "@/server/db/client";
import "@/server/db/register-all";
import { resetDepsForTests } from "@/server/deps";
import { updateName } from "@/server/account/profile";
import { HttpError } from "@/server/http";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { ObjectId } from "mongodb";
import { installClock } from "../helpers/clock";
import { getReq, jsonReq } from "../helpers/http";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { signedIn } from "../helpers/session";

// appendAudit runs for real unless a test makes it fail once (I1: write and audit row are atomic).
vi.mock("@/server/audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/audit")>();
  return { ...actual, appendAudit: vi.fn(actual.appendAudit) };
});

let clock: ReturnType<typeof installClock>;
let logs: ReturnType<typeof vi.spyOn>[] = [];
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reads arbitrary response JSON
const json = async (res: Response) => (await res.json()) as Record<string, any>;

const getProfile = (cookie?: string) => GET(getReq("/api/account/profile", { cookie }));
const patch = (body: unknown, cookie?: string, opts = {}) =>
  PATCH(jsonReq("PATCH", "/api/account/profile", body, { cookie, ...opts }));
const marketing = (body: unknown, cookie?: string) =>
  putMarketing(jsonReq("PUT", "/api/account/consents/marketing", body, { cookie }));

async function auditRows(action: string) {
  return (await getDb()).collection("audit_logs").find({ action }).toArray();
}

/** Signs up through the real upsert, with a consent record unless `consents` is false. */
async function signedUp(id: Identifier, opts: { consents?: boolean } = {}) {
  const now = clock.now();
  const consents: UserConsents = {
    channel: id.channel,
    termsPrivacy: { version: "2026-11-01", at: now },
    adult: { at: now },
    marketing: { optedIn: false, at: now },
  };
  const { user } = await findOrCreateUserByIdentifier(
    id,
    now,
    opts.consents === false ? undefined : { name: "Asha Rao", consents },
  );
  const { token } = await createSession(user, now);
  return { user, cookie: `${SESSION_COOKIE}=${token}` };
}

beforeAll(async () => {
  await startMemoryReplSet();
}, 120_000);
afterAll(async () => {
  resetDepsForTests();
  await stopMemoryReplSet();
});
beforeEach(async () => {
  clock = installClock("2026-12-01T10:00:00Z");
  logs = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );
  await clearCollections(
    USERS_COLLECTION,
    SESSIONS_COLLECTION,
    RATE_LIMITS_COLLECTION,
    "audit_logs",
  );
});

describe("GET /api/account/profile", () => {
  it("answers 401 signed out", async () => {
    const res = await getProfile();
    expect(res.status).toBe(401);
    expect(await json(res)).toEqual({ error: "unauthenticated" });
  });

  it("shows an email-only user's verified email and consents, and nothing internal", async () => {
    const { cookie } = await signedUp({ channel: "email", value: "asha@example.com" });
    const res = await getProfile(cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const { profile } = await json(res);
    expect(profile).toEqual({
      name: "Asha Rao",
      phone: null,
      email: { value: "asha@example.com", verifiedAt: "2026-12-01T10:00:00.000Z" },
      google: false,
      consents: {
        termsVersion: "2026-11-01",
        termsAt: "2026-12-01T10:00:00.000Z",
        adultAt: "2026-12-01T10:00:00.000Z",
        marketing: { optedIn: false, at: "2026-12-01T10:00:00.000Z" },
      },
    });
    for (const key of ["_id", "role", "addresses", "createdAt", "status"]) {
      expect(profile).not.toHaveProperty(key);
    }
  });

  it("hides a phone that is stored but not verified, and shows null name and consents when absent", async () => {
    const { user, cookie } = await signedUp(
      { channel: "email", value: "ravi@example.com" },
      { consents: false },
    );
    await (
      await getDb()
    )
      .collection(USERS_COLLECTION)
      .updateOne({ _id: user._id }, { $set: { phone: "+919876543210" } });
    const { profile } = await json(await getProfile(cookie));
    expect(profile.phone).toBeNull();
    expect(profile.name).toBeNull();
    expect(profile.consents).toBeNull();
    expect(profile.email.value).toBe("ravi@example.com");
  });
});

describe("PATCH /api/account/profile", () => {
  it("trims and stores the name, and audits the field name only", async () => {
    const { user, cookie } = await signedIn();
    const res = await patch({ name: "  Asha Rao " }, cookie);
    expect(res.status).toBe(200);
    expect((await json(res)).profile.name).toBe("Asha Rao");
    const rows = await auditRows("account.profile");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor: { type: "user", userId: user._id, role: "customer" },
      meta: { field: "name" },
    });
    expect(JSON.stringify(rows)).not.toContain("Asha");
  });

  it("answers 403 without an Origin, 400 for a bad body, 401 signed out", async () => {
    const { cookie } = await signedIn();
    expect((await patch({ name: "Asha Rao" }, cookie, { origin: null })).status).toBe(403);
    expect((await patch({ name: "A" }, cookie)).status).toBe(400);
    expect((await patch({ name: "Asha Rao", role: "admin" }, cookie)).status).toBe(400);
    expect((await patch({ name: "Asha Rao" })).status).toBe(401);
    expect(await auditRows("account.profile")).toHaveLength(0);
  });

  it("limits account mutations to 60 an hour, counting an address POST, and keeps the sliding cookie", async () => {
    const { cookie } = await signedIn();
    const address = {
      name: "Asha Rao",
      mobile: "9876543210",
      line1: "12 Rose Lane",
      line2: "Shahdara",
      pincode: "110092",
      city: "New Delhi",
      state: "Delhi",
      makeDefault: false,
    };
    expect(
      (await postAddress(jsonReq("POST", "/api/account/addresses", address, { cookie }))).status,
    ).toBe(201);
    for (let i = 0; i < 59; i++)
      expect((await patch({ name: "Asha Rao" }, cookie)).status).toBe(200);
    clock.advance(2 * 60_000); // past the touch interval, so the session slides
    const res = await patch({ name: "Asha Rao" }, cookie);
    expect(res.status).toBe(429);
    const body = await json(res);
    expect(body.error).toBe("rate_limited");
    expect(body.retryAfterSec).toBeGreaterThan(0);
    expect(res.headers.get("retry-after")).toBe(String(body.retryAfterSec));
    expect(res.headers.get("set-cookie")).toContain("aarv_sid");
    expect((await marketing({ optedIn: true }, cookie)).status).toBe(429);
  });

  it("refuses a suspended user's session", async () => {
    const { user, cookie } = await signedIn();
    await (
      await getDb()
    )
      .collection(USERS_COLLECTION)
      .updateOne({ _id: user._id }, { $set: { status: "suspended" } });
    expect((await patch({ name: "Asha Rao" }, cookie)).status).toBe(401);
    expect((await getProfile(cookie)).status).toBe(401);
  });
});

describe("PUT /api/account/consents/marketing", () => {
  it("records a change once, and a repeat keeps the time and adds no audit row", async () => {
    const { user, cookie } = await signedUp({ channel: "phone", value: "+919876543210" });
    clock.advance(5 * 60_000);
    const first = await marketing({ optedIn: true }, cookie);
    expect(first.status).toBe(200);
    const at = (await json(first)).profile.consents.marketing;
    expect(at).toEqual({ optedIn: true, at: "2026-12-01T10:05:00.000Z" });
    let rows = await auditRows("account.marketing");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor: { userId: user._id }, meta: { optedIn: true } });

    clock.advance(5 * 60_000);
    const again = await marketing({ optedIn: true }, cookie);
    expect(again.status).toBe(200);
    expect((await json(again)).profile.consents.marketing).toEqual(at);
    rows = await auditRows("account.marketing");
    expect(rows).toHaveLength(1);

    const off = await marketing({ optedIn: false }, cookie);
    expect((await json(off)).profile.consents.marketing).toEqual({
      optedIn: false,
      at: "2026-12-01T10:10:00.000Z",
    });
    expect(await auditRows("account.marketing")).toHaveLength(2);
  });

  it("answers 409 no_consent_record for a user without consents, and 400 for a string", async () => {
    const { cookie } = await signedIn();
    const res = await marketing({ optedIn: true }, cookie);
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: "no_consent_record" });
    expect(await auditRows("account.marketing")).toHaveLength(0);
    expect((await marketing({ optedIn: "true" }, cookie)).status).toBe(400);
  });

  it("logs no name, phone or email", async () => {
    const { cookie } = await signedUp({ channel: "email", value: "asha@example.com" });
    await patch({ name: "Meera Iyer" }, cookie);
    await patch({ name: "M" }, cookie);
    await marketing({ optedIn: true }, cookie);
    await getProfile(cookie);
    const logged = JSON.stringify(logs.flatMap((s) => s.mock.calls));
    for (const text of ["Meera", "Asha", "asha@example.com"]) expect(logged).not.toContain(text);
  });
});

describe("an audit row that fails to write", () => {
  const failAuditOnce = () =>
    vi
      .mocked(appendAudit)
      .mockRejectedValueOnce(Object.assign(new Error("x"), { name: "MongoServerError" }));
  const stored = async (id: unknown) =>
    (await getDb()).collection(USERS_COLLECTION).findOne({ _id: id as never });

  it("leaves the name unchanged, and a retry writes the name and its row", async () => {
    const { user, cookie } = await signedUp({ channel: "email", value: "asha@example.com" });
    failAuditOnce();
    expect((await patch({ name: "Meera Iyer" }, cookie)).status).toBe(500);
    expect((await stored(user._id))!.name).toBe("Asha Rao");
    expect(await auditRows("account.profile")).toHaveLength(0);
    const retry = await patch({ name: "Meera Iyer" }, cookie);
    expect(retry.status).toBe(200);
    expect((await stored(user._id))!.name).toBe("Meera Iyer");
    expect(await auditRows("account.profile")).toHaveLength(1);
  });

  it("leaves the consent unchanged, and a retry records the change and its row", async () => {
    const { user, cookie } = await signedUp({ channel: "phone", value: "+919876543210" });
    clock.advance(60_000);
    failAuditOnce();
    expect((await marketing({ optedIn: true }, cookie)).status).toBe(500);
    expect((await stored(user._id))!.consents.marketing).toEqual({
      optedIn: false,
      at: new Date("2026-12-01T10:00:00Z"),
    });
    expect(await auditRows("account.marketing")).toHaveLength(0);
    const retry = await marketing({ optedIn: true }, cookie);
    expect(retry.status).toBe(200);
    expect((await json(retry)).profile.consents.marketing.optedIn).toBe(true);
    expect(await auditRows("account.marketing")).toHaveLength(1);
  });
});

describe("updateName for a user erased after the session check (P12 M9)", () => {
  it("answers 401 unauthenticated, not a 500, and writes no audit row", async () => {
    const err = await updateName(new ObjectId(), "Asha Rao", clock.now()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({ status: 401, code: "unauthenticated" });
    expect(await auditRows("account.profile")).toHaveLength(0);
  });
});
