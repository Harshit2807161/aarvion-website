import type { ObjectId } from "mongodb";
import { z } from "zod";
import { appendAudit } from "../audit.ts";
import { HttpError } from "../http.ts";
import { PersonName } from "../auth/login.ts";
import { USERS_COLLECTION, getUserById, type UserDoc } from "../auth/users.ts";
import { getDb } from "../db/client.ts";
import { withTransaction } from "../db/transaction.ts";
import { marketingChannelsOf, marketingConsent } from "./marketing.ts";

// A name, phone and email are personal data (DPDP): returned only to their owner, and never
// logged, audited or put in an error. Audit rows carry a field name or a flag only.

export type ProfileView = {
  name: string | null;
  phone: { value: string; verifiedAt: string } | null;
  email: { value: string; verifiedAt: string } | null;
  /** Whether a Google account signs in to this one (never its id). */
  google: boolean;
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
    google: u.googleSub !== undefined,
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

/**
 * Sets the name (already parsed by `PersonName`) and audits `account.profile` `{ field: "name" }`
 * in one transaction, so a change never lands without its audit row.
 */
export async function updateName(userId: ObjectId, name: string, now: Date): Promise<ProfileView> {
  const col = await users();
  return withTransaction(async (session) => {
    const user = await col.findOneAndUpdate(
      { _id: userId },
      { $set: { name, updatedAt: now } },
      { returnDocument: "after", session },
    );
    // Erased between the session check and this write: the session is gone with the user.
    if (!user) throw new HttpError(401, "unauthenticated");
    await appendAudit(
      {
        at: now,
        action: "account.profile",
        actor: { type: "user", userId, role: user.role },
        target: { type: "user", id: userId.toHexString() },
        meta: { field: "name" },
      },
      { session },
    );
    return toProfileView(user);
  });
}

/**
 * Sets `consents.marketing` to `marketingConsent(optedIn, now)` (an opt-in names its channels:
 * email alone while SMS is off) in one conditional write: it matches only a
 * user with a consent record whose choice differs, so `at` moves only on a change and parallel
 * repeats change it once. A change and its `account.marketing` `{ optedIn, channels }` audit row share one
 * transaction: consent history (DPDP) is never lost to a failed audit write, and a retry after
 * one finds the choice still unchanged. When nothing matched, a read in the same transaction tells
 * an unchanged choice (ok, `changed: false`, no audit row) from a missing record
 * (`no_consent_record`: staff added by hand and accounts from before sign-up consent).
 */
export async function setMarketingConsent(
  userId: ObjectId,
  optedIn: boolean,
  now: Date,
): Promise<
  { ok: true; profile: ProfileView; changed: boolean } | { ok: false; error: "no_consent_record" }
> {
  const col = await users();
  const consent = marketingConsent(optedIn, now);
  return withTransaction(async (session) => {
    const updated = await col.findOneAndUpdate(
      {
        _id: userId,
        consents: { $type: "object" },
        "consents.marketing.optedIn": { $ne: optedIn },
      },
      { $set: { "consents.marketing": consent, updatedAt: now } },
      { returnDocument: "after", session },
    );
    if (updated) {
      await appendAudit(
        {
          at: now,
          action: "account.marketing",
          actor: { type: "user", userId, role: updated.role },
          target: { type: "user", id: userId.toHexString() },
          meta: { optedIn, channels: marketingChannelsOf(consent).join(",") },
        },
        { session },
      );
      return { ok: true, profile: toProfileView(updated), changed: true } as const;
    }
    const user = await col.findOne({ _id: userId }, { session });
    if (!user?.consents) return { ok: false, error: "no_consent_record" } as const;
    return { ok: true, profile: toProfileView(user), changed: false } as const;
  });
}
