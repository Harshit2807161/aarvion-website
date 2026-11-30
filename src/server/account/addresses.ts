import { ObjectId } from "mongodb";
import { z } from "zod";
import { PersonName } from "../auth/login.ts";
import { USERS_COLLECTION, type UserDoc } from "../auth/users.ts";
import { getDb } from "../db/client.ts";
import { INDIAN_STATES } from "./india.ts";

// An address is personal data (DPDP): it is stored only on the owner's user document, returned
// only to its owner, and never logged, audited or put in an error. Callers log ids at most.

export const ADDRESS_LIMIT = 10;

/**
 * Plain text: trimmed, `min` to `max` characters, and no Unicode control, format, line or
 * paragraph separator, surrogate or private-use character.
 */
export function plainText(min: number, max: number) {
  return z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((s) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}]/u.test(s));
}

export const AddressInput = z.strictObject({
  name: PersonName,
  mobile: z.string().regex(/^[6-9]\d{9}$/),
  line1: plainText(1, 120),
  line2: plainText(1, 120),
  landmark: plainText(0, 80).optional(),
  pincode: z.string().regex(/^[1-9]\d{5}$/),
  city: plainText(1, 60),
  state: z.enum(INDIAN_STATES),
  makeDefault: z.boolean(),
});
export type AddressInput = z.infer<typeof AddressInput>;

export type AddressDoc = Omit<AddressInput, "makeDefault"> & {
  /** ObjectId hex. */
  id: string;
  isDefault: boolean;
  createdAt: Date;
};
/** What an order stores about where it ships: the fields, with no identity of its own. */
export type AddressSnapshot = Omit<AddressDoc, "id" | "isDefault" | "createdAt">;
export type AddressView = Omit<AddressDoc, "createdAt">;

function toView(a: AddressDoc): AddressView {
  return {
    id: a.id,
    name: a.name,
    mobile: a.mobile,
    line1: a.line1,
    line2: a.line2,
    ...(a.landmark === undefined ? {} : { landmark: a.landmark }),
    pincode: a.pincode,
    city: a.city,
    state: a.state,
    isDefault: a.isDefault,
  };
}

async function users() {
  return (await getDb()).collection<UserDoc>(USERS_COLLECTION);
}

/** The user's addresses, default first, then newest first (ids are time-ordered, so they break a tie). */
export async function listAddresses(userId: ObjectId): Promise<AddressView[]> {
  const doc = await (await users()).findOne({ _id: userId }, { projection: { addresses: 1 } });
  const docs = [...(doc?.addresses ?? [])].sort(
    (a, b) =>
      Number(b.isDefault) - Number(a.isDefault) ||
      b.createdAt.getTime() - a.createdAt.getTime() ||
      (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
  );
  return docs.map(toView);
}

/** One of the user's own addresses; ownership holds because it reads the user's own document. */
export async function getAddress(userId: ObjectId, id: string): Promise<AddressDoc | null> {
  const doc = await (await users()).findOne({ _id: userId }, { projection: { addresses: 1 } });
  return doc?.addresses?.find((a) => a.id === id) ?? null;
}

/**
 * Appends an address in one conditional pipeline update, so 11 parallel adds on an empty book
 * store exactly 10. The first address, or `makeDefault`, becomes the default and clears the flag
 * on the others. Every user-supplied value goes through `$literal`: in a pipeline a string that
 * starts with `$` would otherwise be read as a field path.
 *
 * Idempotent: when the book already holds an address with the same fields (everything but the id,
 * the default flag and the date), nothing is appended and that address is returned with
 * `existing: true`, so a retry after a lost reply cannot store a duplicate or spend the cap. The
 * duplicate check is part of the same conditional update, so two parallel identical posts store
 * one. `makeDefault` still applies to the existing address.
 */
export async function addAddress(
  userId: ObjectId,
  input: AddressInput,
  now: Date,
): Promise<
  { ok: true; address: AddressView; existing: boolean } | { ok: false; error: "address_limit" }
> {
  const { makeDefault, ...fields } = input;
  const size = { $size: { $ifNull: ["$addresses", []] } };
  const isDefault = { $or: [{ $literal: makeDefault }, { $eq: [size, 0] }] };
  const id = new ObjectId().toHexString();
  const stored = { id, ...fields, createdAt: now };
  const same = {
    $anyElementTrue: {
      $map: {
        input: { $ifNull: ["$addresses", []] },
        as: "a",
        in: {
          $and: SAME_FIELDS.map((f) => ({
            $eq: [{ $ifNull: [`$$a.${f}`, null] }, { $literal: fields[f] ?? null }],
          })),
        },
      },
    },
  };
  const after = await (
    await users()
  ).findOneAndUpdate(
    { _id: userId, $expr: { $and: [{ $lt: [size, ADDRESS_LIMIT] }, { $not: [same] }] } },
    [
      {
        $set: {
          addresses: {
            $concatArrays: [
              {
                $map: {
                  input: { $ifNull: ["$addresses", []] },
                  as: "a",
                  in: {
                    $cond: [isDefault, { $mergeObjects: ["$$a", { isDefault: false }] }, "$$a"],
                  },
                },
              },
              [{ $mergeObjects: [{ $literal: stored }, { isDefault }] }],
            ],
          },
          updatedAt: { $literal: now },
        },
      },
    ],
    { returnDocument: "after", projection: { addresses: 1 } },
  );
  const saved = after?.addresses?.find((a) => a.id === id);
  if (saved) return { ok: true, address: toView(saved), existing: false };
  // No match: the same address is already stored, or the book is full (the user exists,
  // `requireUser` just read it). A duplicate wins over a full book: the retry succeeded earlier.
  const doc = await (await users()).findOne({ _id: userId }, { projection: { addresses: 1 } });
  const dup = doc?.addresses?.find((a) =>
    SAME_FIELDS.every((f) => (a[f] ?? null) === (fields[f] ?? null)),
  );
  if (!dup) return { ok: false, error: "address_limit" };
  if (makeDefault && !dup.isDefault) {
    await (
      await users()
    ).updateOne({ _id: userId }, [
      {
        $set: {
          addresses: {
            $map: {
              input: "$addresses",
              as: "a",
              in: {
                $mergeObjects: ["$$a", { isDefault: { $eq: ["$$a.id", { $literal: dup.id }] } }],
              },
            },
          },
          updatedAt: { $literal: now },
        },
      },
    ]);
    dup.isDefault = true;
  }
  return { ok: true, address: toView(dup), existing: true };
}

const SAME_FIELDS = [
  "name",
  "mobile",
  "line1",
  "line2",
  "landmark",
  "pincode",
  "city",
  "state",
] as const;
