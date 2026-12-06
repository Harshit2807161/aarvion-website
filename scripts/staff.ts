// Run with: pnpm staff <grant|suspend|reinstate|profile|list> (runbook: docs/dev/runbooks/manage-staff.md).
// The only way a staff role, status or profile changes. Prints ids, roles and a masked
// identifier, never a full phone, email, name or registration number; exits 1 with the error code.
import { parseArgs } from "node:util";
import {
  StaffProfileInput,
  grantStaff,
  listStaff,
  parseStaffIdentifier,
  setStaffProfile,
  suspendStaff,
} from "../src/server/admin/staff.ts";
import type { Identifier } from "../src/server/auth/identifier.ts";
import { STAFF_ROLES } from "../src/server/auth/roles.ts";
import { findUserByIdentifier } from "../src/server/auth/users.ts";
import { closeMongo } from "../src/server/db/client.ts";
import { maskEmail, maskPhone } from "../src/server/security/mask.ts";

const USAGE = `usage:
  pnpm staff grant --id <email|+91…> --role <pharmacist|operations|admin|customer> [--name "<name>"] [--reg-no <no>|--no-reg-no]
  pnpm staff suspend --id <email|+91…>
  pnpm staff reinstate --id <email|+91…>
  pnpm staff profile --id <email|+91…> --name "<name>" [--reg-no <no>|--no-reg-no]
  pnpm staff list`;

const ROLES = [...STAFF_ROLES, "customer"] as const;
type GrantRole = (typeof ROLES)[number];

class Fail extends Error {}
const fail = (code: string): never => {
  throw new Fail(code);
};

const mask = (id: Identifier) => (id.channel === "email" ? maskEmail(id.value) : maskPhone(id.value));

/**
 * The profile to write: `--name` and `--reg-no` / `--no-reg-no` override the stored profile; a
 * registration number neither given nor cleared keeps the stored one, so a role change never
 * drops a pharmacist's number by accident. Undefined when nothing is given.
 */
function profileFrom(
  values: { name?: string; "reg-no"?: string; "no-reg-no"?: boolean },
  stored: { displayName: string; pharmacistRegNo: string | null } | undefined,
): StaffProfileInput | undefined {
  if (values["reg-no"] !== undefined && values["no-reg-no"]) fail("bad_usage");
  const regNoGiven = values["reg-no"] !== undefined || values["no-reg-no"] === true;
  if (values.name === undefined && !regNoGiven) return undefined;
  const parsed = StaffProfileInput.safeParse({
    displayName: values.name ?? stored?.displayName ?? fail("name_required"),
    pharmacistRegNo: values["no-reg-no"]
      ? null
      : (values["reg-no"] ?? stored?.pharmacistRegNo ?? null),
  });
  return parsed.success ? parsed.data : fail("bad_profile");
}

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  const { values } = parseArgs({
    args: rest,
    options: {
      id: { type: "string" },
      role: { type: "string" },
      name: { type: "string" },
      "reg-no": { type: "string" },
      "no-reg-no": { type: "boolean" },
    },
    strict: true,
  });
  const now = new Date();

  if (command === "list") {
    for (const r of await listStaff()) {
      const login = r.lastLoginAt ? r.lastLoginAt.toISOString() : "never";
      const regNo = r.pharmacistRegNo ? "set" : "none";
      console.log(`${r.id}  ${r.role}  ${r.status}  reg-no:${regNo}  last-login:${login}`);
    }
    return;
  }

  if (!["grant", "suspend", "reinstate", "profile"].includes(command ?? "")) fail("bad_usage");
  const id = parseStaffIdentifier(values.id ?? "") ?? fail("bad_identifier");
  const stored = (await findUserByIdentifier(id))?.staff;

  if (command === "grant") {
    const role = (ROLES as readonly string[]).includes(values.role ?? "")
      ? (values.role as GrantRole)
      : fail("bad_role");
    const profile = profileFrom(values, stored);
    if (role !== "customer" && !profile && !stored) fail("name_required");
    const res = await grantStaff({ identifier: id.value, role, profile, now });
    if (!res.ok) fail(res.error);
    else console.log(`${res.created ? "created" : "updated"} ${res.userId} (${mask(id)}) role:${role}`);
    return;
  }

  if (command === "profile") {
    const profile = values.name !== undefined ? profileFrom(values, stored) : fail("name_required");
    const res = await setStaffProfile({ identifier: id.value, profile: profile!, now });
    if (!res.ok) fail(res.error);
    console.log(`profile updated (${mask(id)})`);
    return;
  }

  const suspend = command === "suspend";
  const res = await suspendStaff({ identifier: id.value, suspend, now });
  if (!res.ok) fail(res.error);
  console.log(`${suspend ? "suspended" : "reinstated"} (${mask(id)})`);
}

// `pnpm staff -- grant …` passes the `--` through.
const argv = process.argv.slice(2);
main(argv[0] === "--" ? argv.slice(1) : argv)
  .catch((err: unknown) => {
    if (err instanceof Fail) {
      console.error(err.message);
      if (err.message === "bad_usage") console.error(USAGE);
    } else {
      // An unknown flag (parseArgs) is bad usage. Anything else: the error name only, since a
      // driver message can quote the filter, which holds the identifier.
      const badFlag = err instanceof TypeError && "code" in err;
      console.error(badFlag ? `bad_usage\n${USAGE}` : err instanceof Error ? err.name : "error");
    }
    process.exitCode = 1;
  })
  .finally(() => closeMongo());
