import { randomBytes } from "node:crypto";
import { defineConfig } from "@playwright/test";
import { e2eDbName } from "./e2e/helpers/db";

// 3100 unless E2E_PORT says otherwise: a second checkout can run its own server (and, with
// E2E_MONGODB_DB, its own database) next to one that is already up, instead of reusing it.
const PORT = Number(process.env.E2E_PORT ?? 3100);

// Secrets are generated here, never committed. The spec process reads CRON_SECRET from process.env
// (workers inherit the runner's env, so one value is shared); a value already in the shell wins,
// which is how a run against a server that was started earlier (reuseExistingServer) matches it.
process.env.CRON_SECRET ??= randomBytes(32).toString("hex");
process.env.FAKE_PAYMENTS_SECRET ??= randomBytes(32).toString("hex");

// The email-only launch (SMS_PROVIDER=none), for e2e/sms-off.spec.ts alone: one more process, no
// second build.
const SMS_OFF_PORT = PORT + 1;
process.env.E2E_SMS_OFF_ORIGIN = `http://localhost:${SMS_OFF_PORT}`;
const OTP_PEPPER = randomBytes(32).toString("hex");

const serverEnv = (port: number) => ({
  PORT: String(port),
  MONGODB_URI:
    process.env.MONGODB_URI ?? "mongodb://localhost:27017/?replicaSet=rs0&directConnection=true",
  MONGODB_DB: e2eDbName(),
  APP_URL: `http://localhost:${port}`,
  OTP_PEPPER,
  ALLOW_MOCKS_IN_PROD_BUILD: "1",
  // A disk store (gitignored), so admin-viewer.spec.ts can put files the upload check would
  // refuse straight into the store the server reads.
  FILE_STORE: "local",
  FILE_STORE_LOCAL_DIR: ".data/e2e-files",
  // The fake gateway (/dev/pay) and the prepaid option, which are off unless a preview asks.
  ONLINE_PAYMENTS_PREVIEW: "1",
  // The fake Google (/dev/google) for e2e/google.spec.ts.
  GOOGLE_SIGN_IN_FAKE: "1",
  FAKE_PAYMENTS_SECRET: process.env.FAKE_PAYMENTS_SECRET!,
  // GET /api/cron/notify needs `Authorization: Bearer <CRON_SECRET>`.
  CRON_SECRET: process.env.CRON_SECRET!,
});

export default defineConfig({
  testDir: "./e2e",
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // CI keeps one retry, and the flaky-summary reporter lists every test that needed it in the job
  // summary without failing the run (H16 flake policy; docs/dev/testing.md).
  reporter: process.env.CI
    ? [["github"], ["html", { open: "never" }], ["./scripts/playwright-flaky-summary.ts"]]
    : "list",
  use: { baseURL: `http://localhost:${PORT}`, trace: "on-first-retry" },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    // Safari's and Firefox's engines differ from Chrome's on what the prescription viewer depends
    // on (module CORS in an opaque-origin frame, animation-frame and timer throttling of an
    // offscreen frame, whether a sandboxed frame shares the page's process) and on how a size
    // container is measured (the home rails), so CI's `e2e-browsers` job runs those specs on them.
    // Off by default: `pnpm test:e2e` needs only Chromium installed.
    ...(process.env.E2E_BROWSERS === "all"
      ? (["firefox", "webkit"] as const).map((browserName) => ({
          name: browserName,
          testMatch: /(admin-viewer|rails-layout)\.spec\.ts/,
          use: { browserName },
        }))
      : []),
  ],
  // Started in this order, each once the one before it answers: the second serves the first's build.
  webServer: [
    {
      command: "pnpm build && pnpm start",
      url: `http://localhost:${PORT}/api/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 240_000,
      env: serverEnv(PORT),
    },
    {
      command: "pnpm start",
      url: `http://localhost:${SMS_OFF_PORT}/api/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: { ...serverEnv(SMS_OFF_PORT), SMS_PROVIDER: "none" },
    },
  ],
});
