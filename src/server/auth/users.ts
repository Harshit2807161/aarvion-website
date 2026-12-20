import type { ClientSession, ObjectId } from "mongodb";
import { getDb } from "../db/client.ts";
import { registerIndexes } from "../db/indexes.ts";
import type { Channel, Identifier } from "./identifier.ts";
import { STAFF_ROLES, type Role } from "./roles.ts";
import type { AddressDoc } from "../account/addresses.ts";
import type { MarketingConsent } from "../account/marketing.ts";
import { revokeUserSessions } from "./sessions.ts";

export const USERS_COLLECTION = "users";

registerIndexes(USERS_COLLECTION, [
  {
    key: { phone: 1 },
    name: "phone_unique",
    unique: true,
    partialFilterExpression: { phone: { $type: "string" } },
  },
  {
    key: { email: 1 },
    name: "email_unique",
    unique: true,
    partialFilterExpression: { email: { $type: "string" } },
  },
  {
    key: { googleSub: 1 },
    name: "googleSub_unique",
    unique: true,
    partialFilterExpression: { googleSub: { $type: "string" } },
  },
]);

export { STAFF_ROLES, type Role, type StaffRole } from "./roles.ts";

/**
 * The consent record a sign-up stores (DPDP): which policy version was accepted, when, and on
 * how the person was verified (an OTP channel, or Google for an address Google runs). Written
 * once, on insert; a later login never overwrites it.
 */
export type UserConsents = {
  channel: Channel | "google";
  termsPrivacy: { version: string; at: Date };
  adult: { at: Date };
  /** Read with `marketingChannelsOf` (account/marketing.ts), never `optedIn` alone. */
  marketing: MarketingConsent;
};

export type UserStatus = "active" | "suspended";

export type StaffProfile = {
  displayName: string;
  /** A pharmacist needs it for `rx.decide` (`admin/permissions.ts` `can`); null for staff without one. */
  pharmacistRegNo: string | null;
};

export type UserDoc = {
  _id: ObjectId;
  phone?: string;
  email?: string;
  phoneVerifiedAt?: Date;
  emailVerifiedAt?: Date;
  /**
   * Google's permanent id (`sub`) of the one Google account that opens this account, and when it
   * was tied. Set and removed together, and only by the functions below; never Google's tokens.
   */
  googleSub?: string;
  googleLinkedAt?: Date;
  /** Absent on users created before sign-up consent existed, and on staff inserted by hand. */
  name?: string;
  consents?: UserConsents;
  /** The address book (at most 10, one default); personal data, see `account/addresses.ts`. */
  addresses?: AddressDoc[];
  role: Role;
  /**
   * Absent means active. A suspended user is signed out on every request (`getAuth`) and refused at
   * sign-in after a correct code (`verifyOtpAndLogin`); set it only through `setUserStatus`.
   */
  status?: UserStatus;
  /** Staff only: the name staff screens show and, for a pharmacist, the registration number. */
  staff?: StaffProfile;
  createdAt: Date;
  updatedAt: Date;
  lastLoginAt: Date;
};

export type PublicUser = {
  id: string;
  phone: string | null;
  email: string | null;
  role: Role;
  name: string | null;
};

export function toPublicUser(u: UserDoc): PublicUser {
  return {
    id: u._id.toHexString(),
    phone: u.phone ?? null,
    email: u.email ?? null,
    role: u.role,
    name: u.name ?? null,
  };
}

async function users() {
  return (await getDb()).collection<UserDoc>(USERS_COLLECTION);
}

/** Fixed channel -> user field tables: the caller's string is never used as a field name. */
const IDENTIFIER_FIELD = { phone: "phone", email: "email" } as const;
const VERIFIED_FIELD = { phone: "phoneVerifiedAt", email: "emailVerifiedAt" } as const;

function identifierField(id: Identifier) {
  if (!Object.hasOwn(IDENTIFIER_FIELD, id.channel)) throw new Error("unsupported channel");
  return IDENTIFIER_FIELD[id.channel];
}

/**
 * The filter for an identifier. `$type: "string"` matches the unique indexes' partial filter, so
 * the planner can use them; a plain `{ email: x }` is a collection scan, whose cost would differ
 * for known and unknown identifiers. An upsert still inserts the field from `$eq`.
 */
function identifierFilter(id: Identifier) {
  return { [identifierField(id)]: { $eq: id.value, $type: "string" } };
}

/** The user with this id, or null. */
export async function findUserById(
  id: ObjectId,
  opts: { session?: ClientSession } = {},
): Promise<UserDoc | null> {
  return (await users()).findOne({ _id: id }, { session: opts.session });
}

/** The user holding this verified identifier, or null. Index-backed (see identifierFilter). */
export async function findUserByIdentifier(id: Identifier): Promise<UserDoc | null> {
  return (await users()).findOne(identifierFilter(id));
}

/**
 * Atomic find-or-create keyed on the verified identifier; first verification time is kept.
 * `signup` (name, consents, a Google account) goes in `$setOnInsert` only: an existing user's
 * never change. A Google account another user holds is a duplicate-key error (11000).
 */
export async function findOrCreateUserByIdentifier(
  id: Identifier,
  now: Date,
  signup?: { name: string; consents: UserConsents; googleSub?: string },
): Promise<{ user: UserDoc; created: boolean }> {
  const col = await users();
  const filter = identifierFilter(id);
  const verifiedField = VERIFIED_FIELD[id.channel];
  const onInsert = signup
    ? {
        name: signup.name,
        consents: signup.consents,
        ...(signup.googleSub && { googleSub: signup.googleSub, googleLinkedAt: now }),
      }
    : {};
  const run = () =>
    col.findOneAndUpdate(
      filter,
      {
        $setOnInsert: { role: "customer", createdAt: now, ...onInsert },
        $min: { [verifiedField]: now },
        $set: { lastLoginAt: now, updatedAt: now },
      },
      { upsert: true, returnDocument: "after", includeResultMetadata: true },
    );
  let res;
  try {
    res = await run();
  } catch (err) {
    // Two racing upserts can both try to insert; the loser retries and finds the winner's row.
    if ((err as { code?: number }).code !== 11000) throw err;
    res = await run();
  }
  const user = res.value;
  if (!user) throw new Error("findOrCreateUserByIdentifier: upsert returned no document");
  return { user, created: res.lastErrorObject?.updatedExisting === false };
}

const ACTIVE_CUSTOMER = { role: "customer", status: { $ne: "suspended" } } as const;

/** The user this Google account opens, or null. Index-backed (see identifierFilter). */
export async function findUserByGoogleSub(sub: string): Promise<UserDoc | null> {
  return (await users()).findOne({ googleSub: { $eq: sub, $type: "string" } });
}

/** Stamps a Google sign-in; null when the account is no longer tied, active or a customer. */
export async function recordGoogleLogin(
  userId: ObjectId,
  sub: string,
  now: Date,
): Promise<UserDoc | null> {
  return (await users()).findOneAndUpdate(
    { _id: userId, googleSub: sub, ...ACTIVE_CUSTOMER },
    { $set: { lastLoginAt: now, updatedAt: now } },
    { returnDocument: "after" },
  );
}

/**
 * Ties a Google account to the active customer who holds `email`, in one conditional write. The
 * caller has proved the address. Null, with nothing written, when the user is already tied to any
 * Google account, no longer holds the address, is staff or suspended, or another user holds `sub`.
 */
export async function linkGoogleSub(
  userId: ObjectId,
  email: string,
  sub: string,
  now: Date,
): Promise<UserDoc | null> {
  try {
    return await (
      await users()
    ).findOneAndUpdate(
      { _id: userId, email, googleSub: { $exists: false }, ...ACTIVE_CUSTOMER },
      {
        $set: { googleSub: sub, googleLinkedAt: now, lastLoginAt: now, updatedAt: now },
        $min: { emailVerifiedAt: now },
      },
      { returnDocument: "after" },
    );
  } catch (err) {
    if ((err as { code?: number }).code === 11000) return null;
    throw err;
  }
}

/**
 * Unties Google in the caller's transaction: true when it was tied. Only an account with a verified
 * email matches, so the email code always remains a way in.
 */
export async function unlinkGoogleSub(
  userId: ObjectId,
  now: Date,
  session: ClientSession,
): Promise<boolean> {
  const res = await (
    await users()
  ).updateOne(
    {
      _id: userId,
      googleSub: { $type: "string" },
      email: { $type: "string" },
      emailVerifiedAt: { $type: "date" },
      ...ACTIVE_CUSTOMER,
    },
    { $unset: { googleSub: "", googleLinkedAt: "" }, $set: { updatedAt: now } },
    { session },
  );
  return res.modifiedCount === 1;
}

export async function getUserById(id: ObjectId): Promise<UserDoc | null> {
  return (await users()).findOne({ _id: id });
}

/**
 * Changes a role and revokes every session of that user, so the new role needs a fresh login.
 * With `session` the update joins the caller's transaction (ruling R6: with its audit row) and
 * nothing is revoked: the caller must call `revokeUserSessions` after the commit. `requireStaff`
 * reads the role fresh, so a session missed by the revoke still cannot use the old role.
 */
export async function setUserRole(
  userId: ObjectId,
  role: Role,
  now: Date,
  opts: { session?: ClientSession } = {},
): Promise<boolean> {
  const res = await (
    await users()
  ).updateOne({ _id: userId }, { $set: { role, updatedAt: now } }, { session: opts.session });
  if (res.matchedCount !== 1) return false;
  if (!opts.session) await revokeUserSessions(userId);
  return true;
}

/**
 * Suspends or reactivates a user. A suspension revokes every session of that user; with `session`
 * the update joins the caller's transaction and the caller revokes after the commit (as in
 * `setUserRole`). `getAuth` refuses a suspended user's session either way, so a session created
 * between the update and the revoke is never usable. Reactivating revokes nothing.
 */
export async function setUserStatus(
  userId: ObjectId,
  status: UserStatus,
  now: Date,
  opts: { session?: ClientSession } = {},
): Promise<boolean> {
  const res = await (
    await users()
  ).updateOne({ _id: userId }, { $set: { status, updatedAt: now } }, { session: opts.session });
  if (res.matchedCount !== 1) return false;
  if (status === "suspended" && !opts.session) await revokeUserSessions(userId);
  return true;
}

/**
 * Find-or-create by identifier for the staff command (`admin/staff.ts`): a new user is a customer
 * with no `*VerifiedAt` and no login stamp, so it proves nothing about the identifier until the
 * person signs in with an OTP. An existing user is returned unchanged.
 */
export async function upsertUserByIdentifier(
  id: Identifier,
  now: Date,
  opts: { session?: ClientSession } = {},
): Promise<{ user: UserDoc; created: boolean }> {
  const res = await (
    await users()
  ).findOneAndUpdate(
    identifierFilter(id),
    { $setOnInsert: { role: "customer", createdAt: now, updatedAt: now } },
    { upsert: true, returnDocument: "after", includeResultMetadata: true, session: opts.session },
  );
  if (!res.value) throw new Error("upsertUserByIdentifier: upsert returned no document");
  return { user: res.value, created: res.lastErrorObject?.updatedExisting === false };
}

/**
 * Sets a verified identifier on a user together with its verification time (`updatedAt` too), in
 * the caller's transaction, and returns the document as it was before. The caller proved the
 * identifier with a code sent to it; the old value (if any) is released. The value and its
 * `*VerifiedAt` always change in one write, so a channel is never half set. A unique-index clash
 * (another account holds the identifier) is `identifier_taken`; the server aborts the transaction
 * on that error, so the caller must throw out of it rather than write on. A user who is not an
 * active customer (staff, suspended, gone) is `not_eligible` and nothing is written.
 * A new email also unties Google: that account was tied through the old address, whose next holder
 * (an employer, say) must not keep a way in.
 */
export async function setVerifiedIdentifier(
  userId: ObjectId,
  id: Identifier,
  now: Date,
  session: ClientSession,
): Promise<{ before: UserDoc } | { error: "identifier_taken" | "not_eligible" }> {
  const field = identifierField(id);
  try {
    const before = await (
      await users()
    ).findOneAndUpdate(
      // Customers only, and never a suspended one: a role grant or suspension that commits
      // between the request's reads and this write leaves no match (the caller aborts).
      { _id: userId, role: "customer", status: { $ne: "suspended" } },
      {
        $set: { [field]: id.value, [VERIFIED_FIELD[id.channel]]: now, updatedAt: now },
        ...(id.channel === "email" && { $unset: { googleSub: "", googleLinkedAt: "" } }),
      },
      { returnDocument: "before", session },
    );
    if (!before) return { error: "not_eligible" };
    return { before };
  } catch (err) {
    if ((err as { code?: number }).code === 11000) return { error: "identifier_taken" };
    throw err;
  }
}

/** Replaces the staff profile (`admin/staff.ts` only). Revokes nothing: `can` reads it fresh. */
export async function setUserStaffProfile(
  userId: ObjectId,
  staff: StaffProfile,
  now: Date,
  opts: { session?: ClientSession } = {},
): Promise<boolean> {
  const res = await (
    await users()
  ).updateOne({ _id: userId }, { $set: { staff, updatedAt: now } }, { session: opts.session });
  return res.matchedCount === 1;
}

/** Admins that are not suspended, other than `exceptId`. */
export async function countActiveAdmins(
  exceptId: ObjectId,
  opts: { session?: ClientSession } = {},
): Promise<number> {
  return (await users()).countDocuments(
    { _id: { $ne: exceptId }, role: "admin", status: { $ne: "suspended" } },
    { session: opts.session },
  );
}

/** Every user with a staff role (for `admin/staff.ts` `listStaff`), oldest first. */
export async function findStaffUsers(): Promise<UserDoc[]> {
  return (await users())
    .find({ role: { $in: [...STAFF_ROLES] } })
    .sort({ createdAt: 1, _id: 1 })
    .toArray();
}
