/**
 * Vercel build gate (review R3, I1b; Phase H, H4), run by `pnpm vercel-build` before `next build`.
 * - Every Vercel scope must keep prescription files in a private Blob store: memory and local files
 *   do not persist across functions and are refused at runtime, and that refusal surfaces only on
 *   the first upload.
 * - Production (`VERCEL_ENV=production`) must also pass the production gate
 *   (`src/server/production-gate.ts`), the same check `register()` runs at boot.
 * Failing the build here makes a mis-set scope loud at deploy time. It names keys only, never
 * values. Its imports are relative with `.ts` extensions (the production gate reaches zod through
 * `src/server/env.ts`), so it runs with plain `node --experimental-strip-types`; the spawn test in
 * `vercel-build-gate.test.ts` proves the loader still works. The entry point is
 * `vercel-build-gate-run.ts`, which always runs (no `import.meta.main` check, which a Node before
 * 24.2 leaves undefined, so the gate would silently pass).
 */
import { SMS_TEMPLATES } from "../src/server/notifications/rules.ts";
import { productionGateProblems } from "../src/server/production-gate.ts";

type Env = Record<string, string | undefined>;
export type BuildProblem = { key: string; message: string };

export function vercelBuildProblems(env: Env): BuildProblem[] {
  const onVercel = Boolean(env.VERCEL) || Boolean(env.VERCEL_ENV);
  if (!onVercel) return [];
  const problems: BuildProblem[] = [];
  if (env.FILE_STORE !== "blob") {
    problems.push({
      key: "FILE_STORE",
      message: "FILE_STORE must be blob on every Vercel scope (memory and local do not persist).",
    });
  }
  if (!env.BLOB_READ_WRITE_TOKEN) {
    problems.push({
      key: "BLOB_READ_WRITE_TOKEN",
      message: "BLOB_READ_WRITE_TOKEN is missing: connect this scope's private Blob store.",
    });
  }
  // The production gate checks FILE_STORE and BLOB_READ_WRITE_TOKEN too (it also runs at boot):
  // each key is listed once (preflight R10).
  const seen = new Set(problems.map((p) => p.key));
  for (const p of productionGateProblems(env)) {
    if (!seen.has(p.key)) problems.push(p);
    seen.add(p.key);
  }
  return problems;
}

/**
 * Lines worth reading that do not fail the build (H16 m2): in production with `msg91`, the SMS
 * templates `MSG91_TEMPLATES` has no id for. The gate requires only `otp`; every other missing
 * template silently skips that SMS (`no_template`) until its DLT registration lands. Names only,
 * never an id. An unreadable map is the gate's problem, not a note.
 */
export function vercelBuildNotes(env: Env): string[] {
  if (env.VERCEL_ENV !== "production" || env.SMS_PROVIDER !== "msg91") return [];
  let map: unknown;
  try {
    map = JSON.parse(env.MSG91_TEMPLATES ?? "");
  } catch {
    return [];
  }
  if (typeof map !== "object" || map === null || Array.isArray(map)) return [];
  const missing = SMS_TEMPLATES.filter((t) => !Object.hasOwn(map as object, t));
  if (missing.length === 0) return [];
  return [
    `note: MSG91_TEMPLATES has no id for: ${missing.join(", ")}. Those SMS are skipped until their DLT templates are registered (runbooks/register-sms-templates.md).`,
  ];
}
