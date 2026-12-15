// Run with: pnpm -s privacy <list|erase|refuse> (runbook: docs/dev/runbooks/handle-a-privacy-request.md).
// The only way an account is erased. Prints ids and counts, never a phone, email, name or address;
// exits 1 with the error code. Prints the database name first and refuses production writes
// without --confirm-production, like `pnpm staff`.
import { ObjectId } from "mongodb";
import { parseArgs } from "node:util";
import { closeMongo } from "../src/server/db/client.ts";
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
FILE_STORE=blob with BLOB_READ_WRITE_TOKEN (else it refuses with file_store_required).`;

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
  // The owner types the user id the request names: a request id alone never erases anyone.
  const request = await (await privacyRequests()).findOne({ _id: requestId });
  if (!request) fail("not_found");
  if (values.confirm !== request!.userId.toHexString()) fail("confirm_mismatch");
  const res = await eraseUser({ requestId, now });
  if (!res.ok) fail(res.error);
  else {
    const c = res.counts;
    console.log(
      `erased ${request!.userId.toHexString()} sessions:${c.sessions} carts:${c.carts} prescriptions:${c.prescriptions} notifications:${c.notifications} files:${c.files}`,
    );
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
    } else {
      // An unknown or malformed flag (parseArgs' ERR_PARSE_ARGS_*) is bad usage. Anything else:
      // the error name only, since a driver message can quote a filter.
      const code = err instanceof Error && "code" in err ? String(err.code) : "";
      const badFlag = code.startsWith("ERR_PARSE_ARGS");
      console.error(badFlag ? `bad_usage\n${USAGE}` : err instanceof Error ? err.name : "error");
    }
    process.exitCode = 1;
  })
  .finally(() => closeMongo());
