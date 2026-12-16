import { randomBytes } from "node:crypto";
import { defineConfig } from "@playwright/test";

const PORT = 3100;

// Secrets are generated here, never committed. The spec process reads CRON_SECRET from process.env
// (workers inherit the runner's env, so one value is shared); a value already in the shell wins,
// which is how a run against a server that was started earlier (reuseExistingServer) matches it.
process.env.CRON_SECRET ??= randomBytes(32).toString("hex");
process.env.FAKE_PAYMENTS_SECRET ??= randomBytes(32).toString("hex");

export default defineConfig({
  testDir: "./e2e",
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: { baseURL: `http://localhost:${PORT}`, trace: "on-first-retry" },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  webServer: {
    command: "pnpm build && pnpm start",
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 240_000,
    env: {
      PORT: String(PORT),
      MONGODB_URI:
        process.env.MONGODB_URI ??
        "mongodb://localhost:27017/?replicaSet=rs0&directConnection=true",
      MONGODB_DB: "aarvion_e2e",
      APP_URL: `http://localhost:${PORT}`,
      OTP_PEPPER: randomBytes(32).toString("hex"),
      ALLOW_MOCKS_IN_PROD_BUILD: "1",
      // The fake gateway (/dev/pay) and the prepaid option, which are off unless a preview asks.
      ONLINE_PAYMENTS_PREVIEW: "1",
      FAKE_PAYMENTS_SECRET: process.env.FAKE_PAYMENTS_SECRET,
      // GET /api/cron/notify needs `Authorization: Bearer <CRON_SECRET>`.
      CRON_SECRET: process.env.CRON_SECRET,
    },
  },
});
