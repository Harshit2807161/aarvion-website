import { ObjectId } from "mongodb";
import { z } from "zod";
import { PersonName } from "../auth/login.ts";
import { USERS_COLLECTION, type UserDoc } from "../auth/users.ts";
import { getDb } from "../db/client.ts";
import { HttpError } from "../http.ts";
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

/** An address id from a URL: 24 lowercase hex characters. Anything else answers 404 `not_found`. */
export const AddressId = z.string().regex(/^[0-9a-f]{24}$/);

/** The `[id]` route segment, checked before any read: 404 `not_found` when it is not an `AddressId`. */
export async function addressIdParam(ctx: { params: Promise<{ id: string }> }): Promise<string> {
  const parsed = AddressId.safeParse((await ctx.params).id);
  if (!parsed.success) throw new HttpError(404, "not_found");
  return parsed.data;
}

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

/** Only the user's own document, and only while it still holds `id`: a miss is `not_found`. */
const ownAddress = (userId: ObjectId, id: string) => ({
  _id: userId,
  "addresses.id": { $eq: id },
});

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
 * one. `makeDefault` still applies to the existing address, through a write conditional on that
 * address still being stored; if a parallel delete removed it, the add starts again (at most 3
 * tries, then `AddressRaceError`).
 */
export async function addAddress(
  userId: ObjectId,
  input: AddressInput,
  now: Date,
): Promise<
  { ok: true; address: AddressView; existing: boolean } | { ok: false; error: "address_limit" }
> {
  // A retry only repeats when a parallel delete removed the duplicate between the read and the
  // default write; three tries is plenty, and running out is an internal error, not a 409.
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await tryAddAddress(userId, input, now);
    if (result !== "retry") return result;
  }
  throw new AddressRaceError();
}

/** A duplicate kept disappearing under `addAddress`; answered as a 500 and logged by name. */
export class AddressRaceError extends Error {
  constructor() {
    super("address changed during the write");
    this.name = "AddressRaceError";
  }
}

async function tryAddAddress(
  userId: ObjectId,
  input: AddressInput,
  now: Date,
): Promise<
  | { ok: true; address: AddressView; existing: boolean }
  | { ok: false; error: "address_limit" }
  | "retry"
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
  if (!dup) {
    // Neither stored nor full: a parallel delete removed the duplicate after the append missed.
    if ((doc?.addresses?.length ?? 0) < ADDRESS_LIMIT) return "retry";
    return { ok: false, error: "address_limit" };
  }
  if (makeDefault && !dup.isDefault) {
    // Conditional on the duplicate still being stored: a parallel delete of it may already have
    // handed the default to another address, which an unconditional write would clear.
    const moved = await (
      await users()
    ).findOneAndUpdate(
      ownAddress(userId, dup.id),
      [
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
      ],
      { returnDocument: "after", projection: { addresses: 1 } },
    );
    const current = moved?.addresses?.find((a) => a.id === dup.id);
    // Deleted meanwhile: add it afresh rather than answer with an address that is gone.
    if (!current) return "retry";
    return { ok: true, address: toView(current), existing: true };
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

type NotFound = { ok: false; error: "not_found" };
const NOT_FOUND: NotFound = { ok: false, error: "not_found" };

/**
 * Replaces the fields of one of the user's addresses in one pipeline update; `id`, `createdAt`
 * and the default flag are kept. `makeDefault: true` makes it the default and clears the others;
 * `false` never takes the default away (a non-empty book always has one). User text goes in
 * through `$literal`. An id that is not in the caller's own book is `not_found`.
 */
export async function updateAddress(
  userId: ObjectId,
  id: string,
  input: AddressInput,
  now: Date,
): Promise<{ ok: true; address: AddressView } | NotFound> {
  const { makeDefault, ...fields } = input;
  const target = { $eq: ["$$a.id", { $literal: id }] };
  const after = await (
    await users()
  ).findOneAndUpdate(
    ownAddress(userId, id),
    [
      {
        $set: {
          addresses: {
            $map: {
              input: "$addresses",
              as: "a",
              in: {
                $cond: [
                  target,
                  // Built from the new fields, so a landmark left out of the edit is dropped.
                  {
                    $mergeObjects: [
                      { $literal: fields },
                      {
                        id: "$$a.id",
                        createdAt: "$$a.createdAt",
                        isDefault: { $or: ["$$a.isDefault", { $literal: makeDefault }] },
                      },
                    ],
                  },
                  makeDefault ? { $mergeObjects: ["$$a", { isDefault: false }] } : "$$a",
                ],
              },
            },
          },
          updatedAt: { $literal: now },
        },
      },
    ],
    { returnDocument: "after", projection: { addresses: 1 } },
  );
  const saved = after?.addresses?.find((a) => a.id === id);
  return saved ? { ok: true, address: toView(saved) } : NOT_FOUND;
}

/**
 * Removes one of the user's addresses in one pipeline update of two stages: the first filters it
 * out; the second, when addresses remain and none is the default (the default was removed), makes
 * the newest remaining one the default (greatest `createdAt`, ties: the greater id, the same order
 * as `listAddresses`). Placed orders hold their own snapshot, so they never change.
 */
export async function deleteAddress(
  userId: ObjectId,
  id: string,
  now: Date,
): Promise<{ ok: true } | NotFound> {
  const newer = {
    $or: [
      { $eq: ["$$value", null] },
      { $gt: ["$$this.createdAt", "$$value.createdAt"] },
      {
        $and: [
          { $eq: ["$$this.createdAt", "$$value.createdAt"] },
          { $gt: ["$$this.id", "$$value.id"] },
        ],
      },
    ],
  };
  const after = await (
    await users()
  ).findOneAndUpdate(
    ownAddress(userId, id),
    [
      {
        $set: {
          addresses: {
            $filter: { input: "$addresses", as: "a", cond: { $ne: ["$$a.id", { $literal: id }] } },
          },
          updatedAt: { $literal: now },
        },
      },
      {
        $set: {
          addresses: {
            $cond: [
              {
                $and: [
                  { $gt: [{ $size: "$addresses" }, 0] },
                  { $not: [{ $anyElementTrue: ["$addresses.isDefault"] }] },
                ],
              },
              {
                $let: {
                  vars: {
                    newest: {
                      $reduce: {
                        input: "$addresses",
                        initialValue: null,
                        in: { $cond: [newer, "$$this", "$$value"] },
                      },
                    },
                  },
                  in: {
                    $map: {
                      input: "$addresses",
                      as: "a",
                      in: {
                        $mergeObjects: ["$$a", { isDefault: { $eq: ["$$a.id", "$$newest.id"] } }],
                      },
                    },
                  },
                },
              },
              "$addresses",
            ],
          },
        },
      },
    ],
    { returnDocument: "after", projection: { _id: 1 } },
  );
  return after ? { ok: true } : NOT_FOUND;
}

/** Makes one of the user's addresses the only default, in one pipeline update. */
export async function setDefaultAddress(
  userId: ObjectId,
  id: string,
  now: Date,
): Promise<{ ok: true } | NotFound> {
  const after = await (
    await users()
  ).findOneAndUpdate(
    ownAddress(userId, id),
    [
      {
        $set: {
          addresses: {
            $map: {
              input: "$addresses",
              as: "a",
              in: { $mergeObjects: ["$$a", { isDefault: { $eq: ["$$a.id", { $literal: id }] } }] },
            },
          },
          updatedAt: { $literal: now },
        },
      },
    ],
    { returnDocument: "after", projection: { _id: 1 } },
  );
  return after ? { ok: true } : NOT_FOUND;
}
