// Entry for `pnpm vercel-build` (see vercel-build-gate.ts). It runs unconditionally, so it can
// never exit 0 without checking.
import { vercelBuildNotes, vercelBuildProblems } from "./vercel-build-gate.ts";

for (const note of vercelBuildNotes(process.env)) console.error(`vercel-build gate: ${note}`);
const problems = vercelBuildProblems(process.env);
for (const p of problems) console.error(`vercel-build gate: ${p.message}`);
if (problems.length > 0) process.exit(1);
