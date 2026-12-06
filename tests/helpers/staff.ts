import { SESSION_COOKIE } from "../../src/server/auth/cookie";
import { createSession } from "../../src/server/auth/sessions";
import { USERS_COLLECTION, type StaffRole, type UserDoc } from "../../src/server/auth/users";
import { getDb } from "../../src/server/db/client";
import { getDeps } from "../../src/server/deps";

let counter = 0;

/**
 * Inserts a staff user with a staff profile and opens a real staff-kind session for them.
 * `regNo` defaults to a registration number for a pharmacist and to null for the other roles;
 * `status: "suspended"` stores the user suspended (the session is still created, as if the
 * suspension came after sign-in without revoking it). Each call makes a new user. Uses
 * `getDeps().now()`, so install the test clock first.
 */
export async function seedStaff(
  role: StaffRole,
  opts: { regNo?: string | null; status?: "suspended" } = {},
): Promise<{ user: UserDoc; cookie: string }> {
  const now = getDeps().now();
  const n = counter++;
  const regNo = opts.regNo !== undefined ? opts.regNo : role === "pharmacist" ? `DMC-${n}` : null;
  const doc: Omit<UserDoc, "_id"> = {
    phone: `+9197${String(10_000_000 + n).padStart(8, "0")}`,
    role,
    staff: { displayName: `Staff ${n}`, pharmacistRegNo: regNo },
    ...(opts.status ? { status: opts.status } : {}),
    createdAt: now,
    updatedAt: now,
    lastLoginAt: now,
  };
  const { insertedId } = await (
    await getDb()
  )
    .collection<Omit<UserDoc, "_id">>(USERS_COLLECTION)
    .insertOne(doc);
  const user: UserDoc = { _id: insertedId, ...doc };
  const { token } = await createSession(user, now);
  return { user, cookie: `${SESSION_COOKIE}=${token}` };
}
