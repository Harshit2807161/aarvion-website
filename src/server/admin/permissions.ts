/**
 * Staff capabilities (Phase D). Pure and import-free at runtime, so admin client components may
 * import it (`server-imports.test.ts`). Routes check a capability, never a role (ruling): the
 * guard (`requireStaff`) calls `can`, and the admin UI uses it only to hide what would be refused.
 */
import type { Role, StaffRole } from "@/server/auth/roles";

export const STAFF_CAPS = [
  "dashboard.read",
  "rx.read",
  "rx.file",
  "rx.decide",
  "orders.read",
  "orders.act",
  "queues.act",
  "returns.act",
  "notify.act",
  "products.edit",
  "staff.read",
  "audit.read",
  "enquiries.read",
  "enquiries.act",
] as const;
export type StaffCap = (typeof STAFF_CAPS)[number];

/**
 * What each staff role may do. Operations never get the Rx queue or files (DPDP); admin gets
 * everything (owner, 2026-12-19).
 */
export const ROLE_CAPS: Readonly<Record<StaffRole, readonly StaffCap[]>> = Object.freeze({
  pharmacist: Object.freeze(["dashboard.read", "rx.read", "rx.file", "rx.decide", "orders.read"]),
  operations: Object.freeze([
    "dashboard.read",
    "orders.read",
    "orders.act",
    "queues.act",
    "returns.act",
    "notify.act",
    "enquiries.read",
    "enquiries.act",
  ]),
  admin: Object.freeze([...STAFF_CAPS]),
} satisfies Record<StaffRole, readonly StaffCap[]>);

/**
 * Whether `user` holds `cap`. A customer holds nothing. A pharmacist also needs a non-blank
 * `staff.pharmacistRegNo` for `rx.decide`; an admin decides without one (owner, 2026-12-19).
 * Fails closed on a role outside `ROLE_CAPS` (a legacy value read from the DB).
 */
export function can(
  user: { role: Role; staff?: { pharmacistRegNo: string | null } },
  cap: StaffCap,
): boolean {
  if (user.role === "customer" || !Object.hasOwn(ROLE_CAPS, user.role)) return false;
  if (!ROLE_CAPS[user.role].includes(cap)) return false;
  if (cap === "rx.decide" && user.role === "pharmacist")
    return (user.staff?.pharmacistRegNo?.trim() ?? "") !== "";
  return true;
}
