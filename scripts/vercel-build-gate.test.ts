import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { vercelBuildNotes, vercelBuildProblems } from "./vercel-build-gate.ts";

const TOKEN = "vercel_blob_rw_test_not_a_secret";
const SECRET = "0123456789abcdef0123456789abcdef_not_a_secret";

/**
 * A production env that passes every env key of the production gate (src/server/production-gate.ts).
 * The real config has no pending routes since P9 but still has legal fields, so production builds
 * fail on SITE_CONFIG until the owner's legal facts land; the tests below expect exactly that.
 */
const GOOD_PROD: Record<string, string> = {
  VERCEL: "1",
  VERCEL_ENV: "production",
  APP_URL: "https://aarvion.vercel.app",
  MONGODB_URI: "mongodb+srv://prod-user:pw_not_a_secret@cluster0.example.net/aarvion_prod",
  MONGODB_DB: "aarvion_prod",
  CRON_SECRET: SECRET,
  OTP_PEPPER: SECRET,
  SMS_PROVIDER: "msg91",
  MSG91_AUTH_KEY: SECRET,
  MSG91_SENDER_ID: "AARVON",
  MSG91_TEMPLATES: JSON.stringify({ otp: "otpTemplate0001" }),
  EMAIL_PROVIDER: "resend",
  RESEND_API_KEY: "re_not_a_secret_0123",
  EMAIL_FROM: "Aarvion <orders@aarvion.in>",
  ENQUIRY_INBOX: "bulk@aarvion.in",
  PAYMENTS_PROVIDER: "none",
  FILE_STORE: "blob",
  BLOB_READ_WRITE_TOKEN: TOKEN,
};
/** The config-side keys the real repo still fails today (see GOOD_PROD). */
const CONFIG_KEYS = ["SITE_CONFIG"];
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

describe("vercelBuildNotes (H16 m2)", () => {
  const all = Object.fromEntries(
    [
      "otp",
      "order_placed",
      "rx_approved",
      "rx_rejected",
      "shipped",
      "delivered",
      "cancelled",
      "refunded",
      "out_of_stock",
      "returned_to_sender",
      "on_hold",
    ].map((t) => [t, `${t.replace(/_/g, "").slice(0, 6)}Tmpl01`]),
  );
  it("names each SMS template missing from MSG91_TEMPLATES in production, never an id", () => {
    const notes = vercelBuildNotes(GOOD_PROD);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/MSG91_TEMPLATES has no id for: order_placed, .*on_hold/);
    expect(notes[0]).not.toContain("otpTemplate0001");
  });
  it("says nothing when every template is there, outside production, or without msg91", () => {
    expect(vercelBuildNotes({ ...GOOD_PROD, MSG91_TEMPLATES: JSON.stringify(all) })).toEqual([]);
    expect(vercelBuildNotes({ ...GOOD_PROD, VERCEL_ENV: "preview" })).toEqual([]);
    expect(vercelBuildNotes({ ...GOOD_PROD, SMS_PROVIDER: "mock" })).toEqual([]);
    expect(vercelBuildNotes({ ...GOOD_PROD, MSG91_TEMPLATES: "not json" })).toEqual([]);
  });
  it("prints the note without failing on it", () => {
    const res = runGate({ ...GOOD_PROD, MSG91_TEMPLATES: JSON.stringify(all) });
    expect(res.stderr).not.toContain("note:");
    const missing = runGate(GOOD_PROD);
    expect(missing.stderr).toContain("vercel-build gate: note: MSG91_TEMPLATES has no id for:");
  });
});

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
  it("adds nothing for a correctly configured production env beyond today's config gaps", () => {
    expect(vercelBuildProblems(GOOD_PROD).map((p) => p.key)).toEqual(CONFIG_KEYS);
  });
  it("lists a production gate problem", () => {
    const keys = vercelBuildProblems({ ...GOOD_PROD, SMS_PROVIDER: "mock" }).map((p) => p.key);
    expect(keys).toEqual(["SMS_PROVIDER", "SITE_CONFIG"]);
  });
  it("names FILE_STORE and BLOB_READ_WRITE_TOKEN once each in production (R10 dedupe)", () => {
    const env = { ...GOOD_PROD, FILE_STORE: "memory", BLOB_READ_WRITE_TOKEN: "" };
    const keys = vercelBuildProblems(env).map((p) => p.key);
    expect(keys.filter((k) => k === "FILE_STORE")).toHaveLength(1);
    expect(keys.filter((k) => k === "BLOB_READ_WRITE_TOKEN")).toHaveLength(1);
  });
  it("leaves the e2e build (no VERCEL_ENV, ALLOW_MOCKS_IN_PROD_BUILD=1) and CI untouched", () => {
    expect(vercelBuildProblems({ NODE_ENV: "production", ALLOW_MOCKS_IN_PROD_BUILD: "1" })).toEqual(
      [],
    );
    expect(vercelBuildProblems({ CI: "true", FILE_STORE: "memory" })).toEqual([]);
  });
  it("exits 1 for a Preview env copied into production, naming every key and no value (R10)", () => {
    const preview = {
      VERCEL: "1",
      VERCEL_ENV: "production",
      APP_URL: "http://localhost:3000",
      MONGODB_URI: "mongodb+srv://preview-user:pw_preview_not_a_secret@cluster0.example.net/aarvion_preview",
      MONGODB_DB: "aarvion_preview",
      OTP_PEPPER: SECRET,
      SMS_PROVIDER: "mock",
      EMAIL_PROVIDER: "mock",
      PAYMENTS_PROVIDER: "fake",
      ALLOW_MOCKS_IN_PROD_BUILD: "1",
      FILE_STORE: "memory",
      BLOB_READ_WRITE_TOKEN: TOKEN,
      DEBUG: "blob",
    };
    const res = runGate(preview);
    expect(res.status).toBe(1);
    for (const key of [
      "APP_URL",
      "MONGODB_DB",
      "CRON_SECRET",
      "SMS_PROVIDER",
      "EMAIL_PROVIDER",
      "PAYMENTS_PROVIDER",
      "ALLOW_MOCKS_IN_PROD_BUILD",
      "FILE_STORE",
      "DEBUG",
      "SITE_CONFIG",
    ]) {
      expect(res.stderr).toContain(key);
    }
    for (const value of [preview.APP_URL, preview.MONGODB_URI, "aarvion_preview", SECRET, TOKEN]) {
      expect(res.stderr).not.toContain(value);
    }
    expect(res.stdout).toBe("");
    // Each key is printed once (fix round 1, M4).
    for (const key of ["SMS_PROVIDER", "FILE_STORE", "CRON_SECRET"]) {
      expect(res.stderr.split(key).length - 1).toBe(1);
    }
  });
  it("exits 1 when the env schema refuses a key, naming the key and never its value (H16 I1)", () => {
    const res = runGate({ ...GOOD_PROD, EMAIL_REPLY_TO: "support" });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("vercel-build gate: EMAIL_REPLY_TO is refused by the env schema");
    expect(res.stderr).not.toMatch(/\bsupport\b/);
  });
  it("exits 0 when the store is set", () => {
    const res = runGate({ VERCEL: "1", FILE_STORE: "blob", BLOB_READ_WRITE_TOKEN: TOKEN });
    expect(res.status).toBe(0);
  });
});
