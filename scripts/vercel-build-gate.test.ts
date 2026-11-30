import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { vercelBuildProblems } from "./vercel-build-gate.ts";

const TOKEN = "vercel_blob_rw_test_not_a_secret";
// The entry `pnpm vercel-build` runs. It must check unconditionally: an `import.meta.main` guard
// is undefined on Node before 24.2, so the gate would exit 0 without checking (KR8 M3).
const GATE = path.join(import.meta.dirname, "vercel-build-gate-run.ts");

/** Runs the gate as Vercel would, with only PATH and the given variables. */
function runGate(vars: Record<string, string>) {
  const env = { PATH: process.env.PATH ?? "", ...vars } as unknown as NodeJS.ProcessEnv;
  return spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", GATE], {
    env,
    encoding: "utf8",
  });
}

describe("vercelBuildProblems (review R3, I1b)", () => {
  it("passes outside Vercel whatever the file store", () => {
    expect(vercelBuildProblems({ FILE_STORE: "memory" })).toEqual([]);
  });
  it("passes on Vercel with FILE_STORE=blob and a token", () => {
    expect(
      vercelBuildProblems({ VERCEL: "1", FILE_STORE: "blob", BLOB_READ_WRITE_TOKEN: TOKEN }),
    ).toEqual([]);
  });
  it.each([
    [{ VERCEL: "1" }, ["FILE_STORE", "BLOB_READ_WRITE_TOKEN"]],
    [{ VERCEL: "1", FILE_STORE: "memory", BLOB_READ_WRITE_TOKEN: TOKEN }, ["FILE_STORE"]],
    [{ VERCEL_ENV: "preview", FILE_STORE: "local" }, ["FILE_STORE", "BLOB_READ_WRITE_TOKEN"]],
    [{ VERCEL: "1", FILE_STORE: "blob", BLOB_READ_WRITE_TOKEN: "" }, ["BLOB_READ_WRITE_TOKEN"]],
  ])("fails %o naming %o, never a value", (env, keys) => {
    const problems = vercelBuildProblems(env);
    expect(problems.map((p) => p.key)).toEqual(keys);
    expect(JSON.stringify(problems)).not.toContain(TOKEN);
  });
  it("exits 1 with the problems on stderr when run on Vercel without a Blob store", () => {
    const res = runGate({ VERCEL: "1", FILE_STORE: "memory" });
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/FILE_STORE/);
    expect(res.stderr).toMatch(/BLOB_READ_WRITE_TOKEN/);
  });
  it("is wired to the unconditional entry, and the module itself has no import.meta.main", () => {
    const pkg = JSON.parse(readFileSync(path.join(import.meta.dirname, "../package.json"), "utf8"));
    expect(pkg.scripts["vercel-build"]).toContain("scripts/vercel-build-gate-run.ts && next build");
    const gate = readFileSync(path.join(import.meta.dirname, "vercel-build-gate.ts"), "utf8");
    expect(gate).not.toMatch(/import\.meta\.main\s*\)/);
  });
  it("exits 0 when the store is set", () => {
    const res = runGate({ VERCEL: "1", FILE_STORE: "blob", BLOB_READ_WRITE_TOKEN: TOKEN });
    expect(res.status).toBe(0);
  });
});
