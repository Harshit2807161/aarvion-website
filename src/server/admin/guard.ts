/**
 * The one staff gate (ruling R4: it replaces the unused `requireRole`). Every `/api/admin/**`
 * handler calls `requireStaff(req, cap)` before any read, and every staff mutation and file read
 * calls `limitStaff`. Server only: admin client code imports `admin/permissions` instead.
 */
import type { AuditEntry } from "../audit.ts";
import { requireUser, type AuthContext } from "../auth/guards.ts";
import { STAFF_ROLES, type StaffRole } from "../auth/roles.ts";
import { HttpError } from "../http.ts";
import { hitRateLimit } from "../security/rate-limit.ts";
import { can, type StaffCap } from "./permissions.ts";

export type StaffContext = AuthContext & {
  role: StaffRole;
  /** The audit actor for this staff member's writes. */
  actor: Extract<AuditEntry["actor"], { type: "user" }>;
  displayName: string;
};

/** Shown when a staff user has neither a staff profile nor a name (staff-facing; awaiting owner approval). */
export const STAFF_NAME_FALLBACK = "Staff member";

const isStaffRole = (role: string): role is StaffRole =>
  (STAFF_ROLES as readonly string[]).includes(role);

/**
 * 401 `unauthenticated` without a live session (idle, expired, revoked or suspended: `getAuth`),
 * then 403 `forbidden` unless the session is staff-kind (a customer session of a user promoted
 * since needs a fresh sign-in), the role read fresh from the database is a staff role, and that
 * user `can` use `cap`. `can` gets the stored staff profile, so `rx.decide` sees the pharmacist's
 * registration number. Writes no audit row.
 */
export async function requireStaff(req: Request, cap: StaffCap): Promise<StaffContext> {
  const auth = await requireUser(req);
  const { user } = auth;
  if (auth.session.kind !== "staff" || !isStaffRole(user.role)) {
    throw new HttpError(403, "forbidden");
  }
  const role = user.role;
  if (!can({ role, staff: user.staff }, cap)) throw new HttpError(403, "forbidden");
  return {
    ...auth,
    role,
    actor: { type: "user", userId: user._id, role },
    displayName: user.staff?.displayName ?? user.name ?? STAFF_NAME_FALLBACK,
  };
}

const HOUR_MS = 3_600_000;
const STAFF_LIMITS = {
  mutate: { prefix: "admin:user", limit: 300 },
  file: { prefix: "rx-file:staff", limit: 600 },
} as const;

/**
 * Per staff user and hour: 300 mutations (`admin:user:<id>`), 600 prescription file reads
 * (`rx-file:staff:<id>`). Over it, 429 `rate_limited` with `Retry-After`.
 */
export async function limitStaff(
  staff: StaffContext,
  kind: keyof typeof STAFF_LIMITS,
  now: Date,
): Promise<void> {
  const { prefix, limit } = STAFF_LIMITS[kind];
  const res = await hitRateLimit({
    key: `${prefix}:${staff.user._id.toHexString()}`,
    limit,
    windowMs: HOUR_MS,
    now,
  });
  if (!res.allowed) throw new HttpError(429, "rate_limited", res.retryAfterSec);
}
