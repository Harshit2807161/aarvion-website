// Run with: pnpm -s privacy <list|erase|refuse> (runbook: docs/dev/runbooks/handle-a-privacy-request.md).
// The only way an account is erased. Prints ids and counts, never a phone, email, name or address;
// exits 1 with the error code. Prints the database name first and refuses production writes
// without --confirm-production, like `pnpm staff`.
import { ObjectId } from "mongodb";
import { parseArgs } from "node:util";
import { closeMongo } from "../src/server/db/client.ts";
import { getDeps } from "../src/server/deps.ts";
import { getEnv } from "../src/server/env.ts";
import { eraseUser, refuseRequest } from "../src/server/privacy/erase.ts";
import { privacyRequests } from "../src/server/privacy/requests.ts";
import { isMockForbidden } from "../src/server/providers/guard.ts";

const USAGE = `usage:
  pnpm -s privacy list
  pnpm -s privacy erase --request <requestId> --confirm <userId>
  pnpm -s privacy refuse --request <requestId> --reason <legal_hold|other>
\`erase\` runs only when --confirm equals the user id printed by \`list\` for that request.
Writes to the production database also need --confirm-production, and an erase there needs
FILE_STORE=blob with BLOB_READ_WRITE_TOKEN (else it refuses with file_store_required) and the
settings getDeps() validates (else file_store_unavailable).
Exit codes: 0 done, 1 usage or precondition failed, 2 refused by the rules (open_orders,
staff_account), 3 unexpected error (the result may be unknown: run list).`;

/** Exit codes: 1 a precondition or usage failure, 2 refused by the rules, 3 unexpected (the result may be unknown). */
const EXIT_FAILED = 1;
const EXIT_REFUSED = 2;
const EXIT_UNEXPECTED = 3;
const REFUSALS = new Set(["open_orders", "staff_account"]);

class Fail extends Error {}
const fail = (code: string): never => {
  throw new Fail(code);
};

const HEX = /^[0-9a-f]{24}$/;
const hexId = (v: string | undefined): ObjectId => (v && HEX.test(v) ? new ObjectId(v) : fail("bad_usage"));

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  const { values } = parseArgs({
    args: rest,
    options: {
      request: { type: "string" },
      confirm: { type: "string" },
      reason: { type: "string" },
      "confirm-production": { type: "boolean" },
    },
    strict: true,
  });
  const now = new Date();
  // The database name only (never the URI), so a forgotten MONGODB_DB is visible before a write.
  console.error(`database: ${getEnv().MONGODB_DB}`);

  if (command === "list") {
    const open = await (await privacyRequests()).find({ status: "open" }).sort({ createdAt: 1 }).toArray();
    for (const r of open) {
      console.log(`${r._id.toHexString()}  user:${r.userId.toHexString()}  ${r.createdAt.toISOString()}`);
    }
    if (open.length === 0) console.error("no open requests");
    return;
  }

  if (command !== "erase" && command !== "refuse") fail("bad_usage");
  const requestId = hexId(values.request);
  if (isMockForbidden() && !values["confirm-production"]) fail("production_confirm_required");

  if (command === "refuse") {
    const reason = values.reason;
    if (reason !== "legal_hold" && reason !== "other") fail("bad_reason");
    const res = await refuseRequest({ requestId, reason: reason as "legal_hold" | "other", now });
    if (!res.ok) fail(res.error);
    console.log(`refused ${requestId.toHexString()} reason:${reason}`);
    return;
  }

  // Where mocks are forbidden (production, or any database named like it) the prescription files
  // can only be reached through Vercel Blob. Refuse before anything is deleted rather than erase
  // the records and leave the files to the sweep.
  const env = getEnv();
  if (isMockForbidden() && (env.FILE_STORE !== "blob" || !env.BLOB_READ_WRITE_TOKEN)) {
    fail("file_store_required");
  }
  // The erase's post-commit file deletes need `getDeps()` (production also needs the SMS, email
  // and APP_URL settings it validates) and a reachable file store. Probe both now: a misconfigured
  // shell must not commit an erase whose file deletes then all fail.
  try {
    await getDeps().files.list("rx/", { cursor: null, limit: 1 });
  } catch {
    fail("file_store_unavailable");
  }
  // The owner types the user id the request names: a request id alone never erases anyone.
  const request = await (await privacyRequests()).findOne({ _id: requestId });
  if (!request) fail("not_found");
  if (values.confirm !== request!.userId.toHexString()) fail("confirm_mismatch");
  const res = await eraseUser({ requestId, now });
  if (!res.ok) fail(res.error);
  else {
    const c = res.counts;
    console.log(
      `erased ${request!.userId.toHexString()} sessions:${c.sessions} carts:${c.carts} prescriptions:${c.prescriptions} notifications:${c.notifications} enquiries:${c.enquiries} enquiriesScrubbed:${c.enquiriesScrubbed} files:${c.files}`,
    );
    // Ids only: each of these enquiries was also emailed to ENQUIRY_INBOX under "Ref: <id>",
    // and those emails are deleted by hand (docs/dev/runbooks/handle-a-privacy-request.md).
    if (res.enquiryIds.deleted.length > 0) {
      console.log(`enquiries deleted: ${res.enquiryIds.deleted.join(" ")}`);
    }
    if (res.enquiryIds.scrubbed.length > 0) {
      console.log(`enquiries scrubbed: ${res.enquiryIds.scrubbed.join(" ")}`);
    }
    if (c.files < c.prescriptions) {
      console.error(
        "note: some prescription files were not deleted here; the hourly sweep removes them",
      );
    }
  }
}

// `pnpm privacy -- erase …` passes the `--` through.
const argv = process.argv.slice(2);
main(argv[0] === "--" ? argv.slice(1) : argv)
  .catch((err: unknown) => {
    if (err instanceof Fail) {
      console.error(err.message);
      if (err.message === "bad_usage") console.error(USAGE);
      process.exitCode = REFUSALS.has(err.message) ? EXIT_REFUSED : EXIT_FAILED;
      return;
    }
    // An unknown or malformed flag (parseArgs' ERR_PARSE_ARGS_*) is bad usage. Anything else:
    // the error name only, since a driver message can quote a filter.
    const code = err instanceof Error && "code" in err ? String(err.code) : "";
    if (code.startsWith("ERR_PARSE_ARGS")) {
      console.error(`bad_usage\n${USAGE}`);
      process.exitCode = EXIT_FAILED;
      return;
    }
    console.error(err instanceof Error ? err.name : "error");
    process.exitCode = EXIT_UNEXPECTED;
  })
  .finally(() => closeMongo());
