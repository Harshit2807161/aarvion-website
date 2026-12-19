// Run with: pnpm db:indexes (tsx, so tsconfig `@/` paths and type imports resolve like app code).
//   pnpm db:indexes            create the registered indexes that are missing
//   pnpm db:indexes --check    write nothing; print every difference between the database and the
//                              registry, and exit 1 if there is any (the deploy runbook's step 3)
import { closeMongo, getDb } from "../src/server/db/client.ts";
import { ensureIndexes, findIndexDrift } from "../src/server/db/indexes.ts";
import "../src/server/db/register-all.ts";

const args = process.argv.slice(2);
const check = args.includes("--check");
const unknown = args.filter((a) => a !== "--check");

async function main() {
  if (unknown.length > 0) {
    console.error(`Unknown argument: ${unknown.join(" ")} (only --check is supported)`);
    process.exit(2);
  }
  try {
    const db = await getDb();
    if (check) {
      const drift = await findIndexDrift(db);
      for (const d of drift) {
        console.log(`${d.collection}: ${d.problem} ${d.name} (${d.detail})`);
      }
      if (drift.length > 0) {
        console.error(`${drift.length} index difference(s). Run pnpm db:indexes, or fix the registry.`);
        process.exitCode = 1;
      } else {
        console.log("Indexes match the registry.");
      }
      return;
    }
    const results = await ensureIndexes(db);
    if (results.length === 0) console.log("No indexes registered.");
    for (const r of results) {
      if (r.dropped.length) console.log(`${r.collection}: dropped ${r.dropped.join(", ")}`);
      console.log(
        `${r.collection}: ${r.created.length ? `created ${r.created.join(", ")}` : "up to date"}`,
      );
    }
  } finally {
    await closeMongo();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
