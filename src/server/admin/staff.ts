/**
 * The staff service behind `pnpm staff` (`scripts/staff.ts`), the only way a staff role, status
 * or profile changes (Phase D: the Staff page is read-only). Each change writes the user and its
 * audit row (actor `system`, ids and flags only) in one transaction, and revokes the target's
 * sessions only after the commit (ruling R6). Server only.
 */
import { MongoServerError, type ClientSession } from "mongodb";
import { z } from "zod";
import { appendAudit } from "../audit.ts";
import { normalizeIdentifier, type Identifier } from "../auth/identifier.ts";
import { PersonName } from "../auth/login.ts";
import type { StaffRole } from "../auth/roles.ts";
import { revokeUserSessions } from "../auth/sessions.ts";
import {
  countActiveAdmins,
  findStaffUsers,
  findUserById,
  findUserByIdentifier,
  setUserRole,
  setUserStaffProfile,
  setUserStatus,
  upsertUserByIdentifier,
  type UserDoc,
  type UserStatus,
} from "../auth/users.ts";
import { getDb } from "../db/client.ts";
import { smsOffered } from "../notifications/sms-config.ts";
import { withTransaction } from "../db/transaction.ts";
import { STAFF_NAME_FALLBACK } from "./guard.ts";

export const StaffProfileInput = z.strictObject({
  displayName: PersonName,
  pharmacistRegNo: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9./ -]{3,32}$/)
    .nullable(),
});
export type StaffProfileInput = z.infer<typeof StaffProfileInput>;

export type StaffRow = {
  id: string;
  displayName: string;
  role: StaffRole;
  pharmacistRegNo: string | null;
  status: UserStatus;
  /** Null for a user granted from the command line who has not signed in yet. */
  lastLoginAt: Date | null;
};

/** Ruling R6: an email if the value has an `@`, else an Indian mobile number; null if neither. */
export function parseStaffIdentifier(raw: string): Identifier | null {
  return normalizeIdentifier(raw.includes("@") ? "email" : "phone", raw);
}

const SYSTEM = { type: "system" } as const;
const statusOf = (u: Pick<UserDoc, "status">): UserStatus => u.status ?? "active";
const isActiveAdmin = (u: Pick<UserDoc, "role" | "status">) =>
  u.role === "admin" && statusOf(u) === "active";

/**
 * One fence document that every change removing an active admin increments inside its
 * transaction. Two such changes at once (two admins demoting each other) both write it, so one
 * hits a write conflict and the driver re-runs it against the other's commit; without it each
 * would count the other admin as still active (write skew) and the store would have none.
 */
const FENCE_COLLECTION = "staff_fence";
async function bumpAdminFence(session: ClientSession): Promise<void> {
  await (
    await getDb()
  )
    .collection<{ _id: string; rev: number }>(FENCE_COLLECTION)
    .updateOne({ _id: "admins" }, { $inc: { rev: 1 } }, { upsert: true, session });
}

/** True when `user` is the last active admin, so the change would leave none. */
async function wouldRemoveLastAdmin(user: UserDoc, session: ClientSession): Promise<boolean> {
  await bumpAdminFence(session);
  return (await countActiveAdmins(user._id, { session })) === 0;
}

class LastAdmin extends Error {}

/**
 * Runs `fn` in a transaction, once more after a duplicate key: two first-time upserts of one
 * identifier, or of the fence, can both try to insert, and the retry finds the winner's row.
 * A `LastAdmin` thrown inside aborts the transaction and becomes `null`.
 */
async function run<T>(fn: (s: ClientSession) => Promise<T>): Promise<T | null> {
  const once = () => withTransaction(fn);
  try {
    try {
      return await once();
    } catch (err) {
      if (!(err instanceof MongoServerError && err.code === 11000)) throw err;
      return await once();
    }
  } catch (err) {
    if (err instanceof LastAdmin) return null;
    throw err;
  }
}

const target = (user: UserDoc) => ({ type: "user", id: user._id.toHexString() });

/**
 * Sets the role of the user with this identifier, creating them (as an unverified customer) if
 * unknown, and with `profile` replaces their staff profile. Appends `staff.role` (and
 * `staff.profile` with a profile). A role change revokes the user's sessions after the commit,
 * so the new role needs a fresh sign-in. Refuses to demote the last active admin, and a staff role
 * for a phone number while SMS is off (`phone_sign_in_off`: grant by email; demoting is allowed).
 */
export async function grantStaff(i: {
  identifier: string;
  role: StaffRole | "customer";
  profile?: StaffProfileInput;
  now: Date;
}): Promise<
  | { ok: true; userId: string; created: boolean }
  | { ok: false; error: "bad_identifier" | "last_admin" | "phone_sign_in_off" }
> {
  const id = parseStaffIdentifier(i.identifier);
  if (!id) return { ok: false, error: "bad_identifier" };
  // While SMS is off a phone cannot sign in, so a staff role on one could never be used.
  if (id.channel === "phone" && i.role !== "customer" && !smsOffered()) {
    return { ok: false, error: "phone_sign_in_off" };
  }
  const profile = i.profile && StaffProfileInput.parse(i.profile);
  const done = await run(async (session) => {
    const { user, created } = await upsertUserByIdentifier(id, i.now, { session });
    if (isActiveAdmin(user) && i.role !== "admin" && (await wouldRemoveLastAdmin(user, session))) {
      throw new LastAdmin();
    }
    await setUserRole(user._id, i.role, i.now, { session });
    await appendAudit(
      {
        at: i.now,
        action: "staff.role",
        actor: SYSTEM,
        target: target(user),
        meta: { from: user.role, to: i.role, via: "cli" },
      },
      { session },
    );
    if (profile) await writeProfile(user, profile, i.now, session);
    return { user, created };
  });
  if (!done) return { ok: false, error: "last_admin" };
  if (done.user.role !== i.role) await revokeUserSessions(done.user._id);
  return { ok: true, userId: done.user._id.toHexString(), created: done.created };
}

/**
 * Suspends (`suspend: true`) or reinstates the user with this identifier and appends
 * `staff.status`. A suspension revokes their sessions after the commit. Refuses to suspend the
 * last active admin. An unknown or malformed identifier is `not_found`.
 */
export async function suspendStaff(i: {
  identifier: string;
  suspend: boolean;
  now: Date;
}): Promise<{ ok: true } | { ok: false; error: "not_found" | "last_admin" }> {
  const id = parseStaffIdentifier(i.identifier);
  const user = id && (await findUserByIdentifier(id));
  if (!user) return { ok: false, error: "not_found" };
  const to: UserStatus = i.suspend ? "suspended" : "active";
  const done = await run(async (session) => {
    const fresh = await findUserById(user._id, { session });
    if (!fresh) return "not_found" as const;
    if (i.suspend && isActiveAdmin(fresh) && (await wouldRemoveLastAdmin(fresh, session))) {
      throw new LastAdmin();
    }
    await setUserStatus(fresh._id, to, i.now, { session });
    await appendAudit(
      {
        at: i.now,
        action: "staff.status",
        actor: SYSTEM,
        target: target(fresh),
        meta: { from: statusOf(fresh), to, via: "cli" },
      },
      { session },
    );
    return "ok" as const;
  });
  if (done === null) return { ok: false, error: "last_admin" };
  if (done === "not_found") return { ok: false, error: "not_found" };
  if (i.suspend) await revokeUserSessions(user._id);
  return { ok: true };
}

async function writeProfile(
  user: UserDoc,
  profile: StaffProfileInput,
  now: Date,
  session: ClientSession,
): Promise<void> {
  await setUserStaffProfile(user._id, profile, now, { session });
  await appendAudit(
    {
      at: now,
      action: "staff.profile",
      actor: SYSTEM,
      target: target(user),
      meta: { regNoSet: profile.pharmacistRegNo !== null },
    },
    { session },
  );
}

/**
 * Replaces the staff profile of the user with this identifier and appends `staff.profile`
 * (`meta` says only whether a registration number is set). Revokes nothing: `requireStaff` reads
 * the profile fresh on every request.
 */
export async function setStaffProfile(i: {
  identifier: string;
  profile: StaffProfileInput;
  now: Date;
}): Promise<{ ok: true } | { ok: false; error: "not_found" }> {
  const id = parseStaffIdentifier(i.identifier);
  const user = id && (await findUserByIdentifier(id));
  if (!user) return { ok: false, error: "not_found" };
  const profile = StaffProfileInput.parse(i.profile);
  await withTransaction((session) => writeProfile(user, profile, i.now, session));
  return { ok: true };
}

/** Every staff user, without phone or email (a view that ever shows them masks them). */
export async function listStaff(): Promise<StaffRow[]> {
  return (await findStaffUsers()).map((u) => ({
    id: u._id.toHexString(),
    displayName: u.staff?.displayName ?? u.name ?? STAFF_NAME_FALLBACK,
    role: u.role as StaffRole,
    pharmacistRegNo: u.staff?.pharmacistRegNo ?? null,
    status: statusOf(u),
    lastLoginAt: (u.lastLoginAt as Date | undefined) ?? null,
  }));
}
