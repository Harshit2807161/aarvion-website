// Entry for `pnpm vercel-build` (see vercel-build-gate.ts). It runs unconditionally, so it can
// never exit 0 without checking.
import { vercelBuildProblems } from "./vercel-build-gate.ts";

const problems = vercelBuildProblems(process.env);
for (const p of problems) console.error(`vercel-build gate: ${p.message}`);
if (problems.length > 0) process.exit(1);
