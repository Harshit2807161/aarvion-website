import type { ObjectId } from "mongodb";
import { z } from "zod";
import { appendAudit } from "../audit.ts";
import { PersonName } from "../auth/login.ts";
import { USERS_COLLECTION, getUserById, type UserDoc } from "../auth/users.ts";
import { getDb } from "../db/client.ts";

// A name, phone and email are personal data (DPDP): returned only to their owner, and never
// logged, audited or put in an error. Audit rows carry a field name or a flag only.

export type ProfileView = {
  name: string | null;
  phone: { value: string; verifiedAt: string } | null;
  email: { value: string; verifiedAt: string } | null;
  consents: {
    termsVersion: string;
    termsAt: string;
    adultAt: string;
    marketing: { optedIn: boolean; at: string };
  } | null;
};

export const ProfilePatch = z.strictObject({ name: PersonName });
export const MarketingBody = z.strictObject({ optedIn: z.boolean() });

/** A channel shows only when both its value and its verification time are stored. */
function channel(value: string | undefined, verifiedAt: Date | undefined) {
  return value !== undefined && verifiedAt !== undefined
    ? { value, verifiedAt: verifiedAt.toISOString() }
    : null;
}

function toProfileView(u: UserDoc): ProfileView {
  const c = u.consents;
  return {
    name: u.name ?? null,
    phone: channel(u.phone, u.phoneVerifiedAt),
    email: channel(u.email, u.emailVerifiedAt),
    consents: c
      ? {
          termsVersion: c.termsPrivacy.version,
          termsAt: c.termsPrivacy.at.toISOString(),
          adultAt: c.adult.at.toISOString(),
          marketing: { optedIn: c.marketing.optedIn, at: c.marketing.at.toISOString() },
        }
      : null,
  };
}

async function users() {
  return (await getDb()).collection<UserDoc>(USERS_COLLECTION);
}

/** The caller's own profile, or null when the user no longer exists. */
export async function getProfile(userId: ObjectId): Promise<ProfileView | null> {
  const user = await getUserById(userId);
  return user ? toProfileView(user) : null;
}

/** Sets the name (already parsed by `PersonName`) and audits `account.profile` `{ field: "name" }`. */
export async function updateName(userId: ObjectId, name: string, now: Date): Promise<ProfileView> {
  const user = await (
    await users()
  ).findOneAndUpdate(
    { _id: userId },
    { $set: { name, updatedAt: now } },
    { returnDocument: "after" },
  );
  if (!user) throw new Error("updateName: user not found");
  await appendAudit({
    at: now,
    action: "account.profile",
    actor: { type: "user", userId, role: user.role },
    target: { type: "user", id: userId.toHexString() },
    meta: { field: "name" },
  });
  return toProfileView(user);
}

/**
 * Sets `consents.marketing` to `{ optedIn, at: now }` in one conditional write: it matches only a
 * user with a consent record whose choice differs, so `at` moves only on a change and parallel
 * repeats change it once. When nothing matched, a second read tells an unchanged choice (ok,
 * `changed: false`, no audit row) from a missing record (`no_consent_record`: staff added by hand
 * and accounts from before sign-up consent). A change audits `account.marketing` `{ optedIn }`.
 */
export async function setMarketingConsent(
  userId: ObjectId,
  optedIn: boolean,
  now: Date,
): Promise<
  { ok: true; profile: ProfileView; changed: boolean } | { ok: false; error: "no_consent_record" }
> {
  const updated = await (
    await users()
  ).findOneAndUpdate(
    { _id: userId, consents: { $type: "object" }, "consents.marketing.optedIn": { $ne: optedIn } },
    { $set: { "consents.marketing": { optedIn, at: now }, updatedAt: now } },
    { returnDocument: "after" },
  );
  if (updated) {
    await appendAudit({
      at: now,
      action: "account.marketing",
      actor: { type: "user", userId, role: updated.role },
      target: { type: "user", id: userId.toHexString() },
      meta: { optedIn },
    });
    return { ok: true, profile: toProfileView(updated), changed: true };
  }
  const user = await getUserById(userId);
  if (!user?.consents) return { ok: false, error: "no_consent_record" };
  return { ok: true, profile: toProfileView(user), changed: false };
}
