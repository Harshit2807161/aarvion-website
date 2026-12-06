import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  grantStaff,
  listStaff,
  parseStaffIdentifier,
  setStaffProfile,
  suspendStaff,
} from "@/server/admin/staff";
import { sendOtp, verifyOtpAndLogin } from "@/server/auth/login";
import { OTP_COLLECTION } from "@/server/auth/otp";
import { SESSIONS_COLLECTION, resolveSession } from "@/server/auth/sessions";
import { USERS_COLLECTION, findUserByIdentifier, type UserDoc } from "@/server/auth/users";
import { getDb, getMongoClient } from "@/server/db/client";
import { resetDepsForTests } from "@/server/deps";
import "@/server/db/register-all.ts";
import { getEnv, resetEnvForTests } from "@/server/env";
import { OUTBOX_COLLECTION } from "@/server/providers/outbox";
import { RATE_LIMITS_COLLECTION } from "@/server/security/rate-limit";
import { installClock } from "../helpers/clock";
import { clearCollections, startMemoryReplSet, stopMemoryReplSet } from "../helpers/mongo";
import { lastOtpCode } from "../helpers/otp";
import { runPnpm } from "../helpers/run-script";
import { seedStaff } from "../helpers/staff";

const AUDIT = "audit_logs";
const EMAIL = "new.pharmacist@example.com";
const PROFILE = { displayName: "Asha Rao", pharmacistRegNo: "DL/12345" };
let clock: ReturnType<typeof installClock>;

beforeAll(async () => {
  vi.stubEnv("OTP_PEPPER", "x".repeat(64));
  resetEnvForTests();
  await startMemoryReplSet();
}, 120_000);
afterAll(async () => {
  resetDepsForTests();
  await stopMemoryReplSet();
  vi.unstubAllEnvs();
  resetEnvForTests();
});
beforeEach(async () => {
  resetDepsForTests();
  clock = installClock("2026-12-01T04:30:00Z");
  await clearCollections(
    USERS_COLLECTION,
    SESSIONS_COLLECTION,
    AUDIT,
    OTP_COLLECTION,
    OUTBOX_COLLECTION,
    RATE_LIMITS_COLLECTION,
  );
});

const now = () => clock.now();
const db = async () => getDb();
const auditOf = async (action: string) => (await db()).collection(AUDIT).find({ action }).toArray();
const sessionsOf = async (user: Pick<UserDoc, "_id">) =>
  (await db()).collection(SESSIONS_COLLECTION).countDocuments({ userId: user._id });
const userById = async (id: UserDoc["_id"]) =>
  (await db()).collection<UserDoc>(USERS_COLLECTION).findOne({ _id: id });
const phoneOf = (u: UserDoc) => u.phone!;

describe("parseStaffIdentifier", () => {
  it("reads an email when the value has an @, else a phone", () => {
    expect(parseStaffIdentifier(" Asha@Example.com ")).toEqual({
      channel: "email",
      value: "asha@example.com",
    });
    expect(parseStaffIdentifier("98765 43210")).toEqual({
      channel: "phone",
      value: "+919876543210",
    });
    expect(parseStaffIdentifier("not-a-thing")).toBeNull();
    expect(parseStaffIdentifier("a@")).toBeNull();
  });
});

describe("grantStaff", () => {
  it("creates an unknown email as staff without verifying it, and the owner's OTP then signs in as that user with a staff session", async () => {
    const res = await grantStaff({
      identifier: EMAIL,
      role: "pharmacist",
      profile: PROFILE,
      now: now(),
    });
    expect(res).toMatchObject({ ok: true, created: true });
    const user = await findUserByIdentifier({ channel: "email", value: EMAIL });
    expect(user).toMatchObject({ role: "pharmacist", staff: PROFILE });
    expect(user?.emailVerifiedAt).toBeUndefined();
    expect(user?.phoneVerifiedAt).toBeUndefined();
    expect(res.ok && res.userId).toBe(user?._id.toHexString());

    const rows = await auditOf("staff.role");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor: { type: "system" },
      target: { type: "user", id: user?._id.toHexString() },
      meta: { from: "customer", to: "pharmacist", via: "cli" },
    });
    expect(JSON.stringify(rows)).not.toContain(EMAIL);

    const sent = await sendOtp({ channel: "email", identifier: EMAIL, ipBucket: "t", now: now() });
    expect(sent.ok).toBe(true);
    const code = await lastOtpCode(EMAIL);
    const login = await verifyOtpAndLogin({
      channel: "email",
      identifier: EMAIL,
      code,
      ipBucket: "t",
      existingToken: null,
      now: now(),
    });
    expect(login).toMatchObject({ ok: true, isNewUser: false, kind: "staff" });
    if (!login.ok) throw new Error("login failed");
    expect(login.user.id).toBe(user?._id.toHexString());
    expect((await resolveSession(login.token, now()))?.session.kind).toBe("staff");
  });

  it("refuses an identifier that is neither an email nor an Indian mobile", async () => {
    expect(await grantStaff({ identifier: "12345", role: "admin", now: now() })).toEqual({
      ok: false,
      error: "bad_identifier",
    });
    expect(await (await db()).collection(USERS_COLLECTION).countDocuments()).toBe(0);
  });

  it("promotes an existing customer without touching their name, and keeps an existing verified time", async () => {
    const { user } = await seedStaff("operations");
    await (
      await db()
    )
      .collection<UserDoc>(USERS_COLLECTION)
      .updateOne({ _id: user._id }, { $set: { role: "customer", phoneVerifiedAt: now() } });
    clock.advance(60_000);
    const res = await grantStaff({ identifier: phoneOf(user), role: "admin", now: now() });
    expect(res).toEqual({ ok: true, userId: user._id.toHexString(), created: false });
    const after = await userById(user._id);
    expect(after?.role).toBe("admin");
    expect(after?.phoneVerifiedAt).toEqual(user.createdAt);
    expect(after?.staff).toEqual(user.staff);
  });

  it("revokes every session of the target on a role change", async () => {
    const { user } = await seedStaff("pharmacist");
    const { user: other } = await seedStaff("pharmacist");
    expect(await sessionsOf(user)).toBe(1);
    const res = await grantStaff({ identifier: phoneOf(user), role: "operations", now: now() });
    expect(res.ok).toBe(true);
    expect(await sessionsOf(user)).toBe(0);
    expect(await sessionsOf(other)).toBe(1);
  });

  it("refuses to demote the only active admin, and allows it with a second admin", async () => {
    const { user: a } = await seedStaff("admin");
    expect(await grantStaff({ identifier: phoneOf(a), role: "customer", now: now() })).toEqual({
      ok: false,
      error: "last_admin",
    });
    expect((await userById(a._id))?.role).toBe("admin");
    expect(await sessionsOf(a)).toBe(1);
    expect(await auditOf("staff.role")).toHaveLength(0);

    // A suspended second admin does not count.
    await seedStaff("admin", { status: "suspended" });
    expect(await grantStaff({ identifier: phoneOf(a), role: "operations", now: now() })).toEqual({
      ok: false,
      error: "last_admin",
    });

    await seedStaff("admin");
    const res = await grantStaff({ identifier: phoneOf(a), role: "operations", now: now() });
    expect(res.ok).toBe(true);
    expect((await userById(a._id))?.role).toBe("operations");
    expect(await sessionsOf(a)).toBe(0);
  });

  it("lets only one of two admins be removed at once (no write skew), over 20 rounds", async () => {
    for (let round = 0; round < 20; round++) {
      await clearCollections(USERS_COLLECTION, SESSIONS_COLLECTION, AUDIT);
      const { user: a } = await seedStaff("admin");
      const { user: b } = await seedStaff("admin");
      const results = await Promise.all([
        grantStaff({ identifier: phoneOf(a), role: "customer", now: now() }),
        suspendStaff({ identifier: phoneOf(b), suspend: true, now: now() }),
      ]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok && r.error === "last_admin")).toHaveLength(1);
      const admins = await (
        await db()
      )
        .collection(USERS_COLLECTION)
        .countDocuments({ role: "admin", status: { $ne: "suspended" } });
      expect(admins).toBe(1);
    }
  });
});

describe("suspendStaff", () => {
  it("suspends a staff member, revokes their sessions after the commit and audits it; reinstating revokes nothing", async () => {
    const { user } = await seedStaff("operations");
    expect(await suspendStaff({ identifier: phoneOf(user), suspend: true, now: now() })).toEqual({
      ok: true,
    });
    expect((await userById(user._id))?.status).toBe("suspended");
    expect(await sessionsOf(user)).toBe(0);
    const rows = await auditOf("staff.status");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor: { type: "system" },
      target: { type: "user", id: user._id.toHexString() },
      meta: { from: "active", to: "suspended", via: "cli" },
    });

    expect(await suspendStaff({ identifier: phoneOf(user), suspend: false, now: now() })).toEqual({
      ok: true,
    });
    expect((await userById(user._id))?.status).toBe("active");
    expect(await auditOf("staff.status")).toHaveLength(2);
  });

  it("answers not_found for an unknown or malformed identifier", async () => {
    expect(await suspendStaff({ identifier: "x@example.com", suspend: true, now: now() })).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(await suspendStaff({ identifier: "nope", suspend: true, now: now() })).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(await auditOf("staff.status")).toHaveLength(0);
  });

  it("refuses to suspend the only active admin, and allows it with a second admin", async () => {
    const { user: a } = await seedStaff("admin");
    expect(await suspendStaff({ identifier: phoneOf(a), suspend: true, now: now() })).toEqual({
      ok: false,
      error: "last_admin",
    });
    expect(await sessionsOf(a)).toBe(1);
    await seedStaff("admin");
    expect(await suspendStaff({ identifier: phoneOf(a), suspend: true, now: now() })).toEqual({
      ok: true,
    });
    expect(await sessionsOf(a)).toBe(0);
  });
});

describe("setStaffProfile", () => {
  it("writes the profile and audits only whether a registration number is set", async () => {
    const { user } = await seedStaff("pharmacist");
    const res = await setStaffProfile({ identifier: phoneOf(user), profile: PROFILE, now: now() });
    expect(res).toEqual({ ok: true });
    expect((await userById(user._id))?.staff).toEqual(PROFILE);
    const rows = await auditOf("staff.profile");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.meta).toEqual({ regNoSet: true });
    expect(JSON.stringify(rows)).not.toContain(PROFILE.pharmacistRegNo);
    expect(JSON.stringify(rows)).not.toContain(PROFILE.displayName);
  });

  it("answers not_found for an unknown user", async () => {
    expect(await setStaffProfile({ identifier: EMAIL, profile: PROFILE, now: now() })).toEqual({
      ok: false,
      error: "not_found",
    });
  });
});

describe("listStaff", () => {
  it("lists staff only, without phone or email", async () => {
    const { user } = await seedStaff("pharmacist");
    await seedStaff("admin", { status: "suspended" });
    await (await db()).collection(USERS_COLLECTION).insertOne({
      phone: "+919999900000",
      role: "customer",
      createdAt: now(),
      updatedAt: now(),
      lastLoginAt: now(),
    });
    const rows = await listStaff();
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(
        ["displayName", "id", "lastLoginAt", "pharmacistRegNo", "role", "status"].sort(),
      );
    }
    expect(rows.find((r) => r.id === user._id.toHexString())).toMatchObject({
      role: "pharmacist",
      status: "active",
      displayName: user.staff?.displayName,
    });
    expect(rows.find((r) => r.role === "admin")?.status).toBe("suspended");
  });
});

describe("pnpm staff", () => {
  const env = () => ({ ...process.env });

  it("grants then lists the role, and never prints the email", async () => {
    const grant = await runPnpm(
      [
        "--silent",
        "staff",
        "grant",
        "--id",
        EMAIL,
        "--role",
        "pharmacist",
        "--name",
        "Asha Rao",
        "--reg-no",
        "DL/12345",
      ],
      env(),
    );
    expect(grant.status, grant.stderr).toBe(0);
    const user = await findUserByIdentifier({ channel: "email", value: EMAIL });
    expect(user?.role).toBe("pharmacist");
    expect(grant.stdout).toContain(user!._id.toHexString());

    const list = await runPnpm(["--silent", "staff", "list"], env());
    expect(list.status, list.stderr).toBe(0);
    expect(list.stdout).toContain(user!._id.toHexString());
    expect(list.stdout).toContain("pharmacist");
    for (const out of [grant.stdout, grant.stderr, list.stdout, list.stderr]) {
      expect(out).not.toContain(EMAIL);
      expect(out).not.toContain("DL/12345");
      expect(out).not.toContain("Asha Rao");
    }
  }, 60_000);

  it("keeps a stored registration number unless --reg-no or --no-reg-no says otherwise", async () => {
    const { user } = await seedStaff("pharmacist", { regNo: "DL/777" });
    const id = phoneOf(user);
    const promote = await runPnpm(
      ["--silent", "staff", "grant", "--id", id, "--role", "admin"],
      env(),
    );
    expect(promote.status, promote.stderr).toBe(0);
    expect((await userById(user._id))?.staff).toEqual(user.staff);

    const clear = await runPnpm(
      ["--silent", "staff", "profile", "--id", id, "--name", "Ravi Kumar", "--no-reg-no"],
      env(),
    );
    expect(clear.status, clear.stderr).toBe(0);
    expect((await userById(user._id))?.staff).toEqual({
      displayName: "Ravi Kumar",
      pharmacistRegNo: null,
    });

    const bad = await runPnpm(["--silent", "staff", "grant", "--id", id, "--role", "owner"], env());
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("bad_role");
    const unknown = await runPnpm(["--silent", "staff", "frobnicate"], env());
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain("bad_usage");
  }, 60_000);

  it("names the database on stderr, and refuses a production write without --confirm-production", async () => {
    const prod = { ...process.env, MONGODB_DB: "aarvion_prod" };
    const args = [
      "--silent",
      "staff",
      "grant",
      "--id",
      EMAIL,
      "--role",
      "admin",
      "--name",
      "Asha Rao",
    ];
    const refused = await runPnpm(args, prod);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("database: aarvion_prod");
    expect(refused.stderr).toContain("production_confirm_required");
    const prodDb = (await getMongoClient()).db("aarvion_prod");
    expect(await prodDb.collection(USERS_COLLECTION).countDocuments()).toBe(0);

    const ok = await runPnpm([...args, "--confirm-production"], prod);
    expect(ok.status, ok.stderr).toBe(0);
    expect(await prodDb.collection(USERS_COLLECTION).countDocuments({ role: "admin" })).toBe(1);
    // Reads need no confirmation; the URI is never printed.
    const list = await runPnpm(["--silent", "staff", "list"], prod);
    expect(list.status, list.stderr).toBe(0);
    for (const out of [refused, ok, list]) {
      expect(out.stdout + out.stderr).not.toContain(process.env.MONGODB_URI!);
    }
    await prodDb.dropDatabase();

    const dev = await runPnpm(["--silent", "staff", "list"], env());
    expect(dev.stderr).toContain(`database: ${getEnv().MONGODB_DB}`);
  }, 60_000);

  it("reports a missing --id as bad_usage", async () => {
    const res = await runPnpm(["--silent", "staff", "suspend"], env());
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("bad_usage");
  }, 60_000);

  it("exits 1 with the error code for the last admin", async () => {
    const { user } = await seedStaff("admin");
    const res = await runPnpm(["--silent", "staff", "suspend", "--id", phoneOf(user)], env());
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("last_admin");
    expect(res.stdout + res.stderr).not.toContain(phoneOf(user));
  }, 60_000);
});
