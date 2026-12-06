import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Static design prototype (reference artefact, not app code):
    "design/**",
  ]),
  // Server code logs only through `log` (src/server/log.ts). src/server/log-guard.test.ts is the
  // real guard (an eslint-disable comment cannot silence it) and asserts these blocks.
  {
    name: "aarvion/no-console",
    files: ["src/**/*.{ts,tsx}"],
    rules: { "no-console": "error" },
  },
  {
    name: "aarvion/no-console-exempt",
    files: [
      "src/server/log.ts",
      "src/**/*.test.{ts,tsx}",
      "src/app/error.tsx",
      "src/app/global-error.tsx",
    ],
    rules: { "no-console": "off" },
  },
  // RAW_CONSOLE_RATCHET in log-guard.test.ts, path for path (ruling R8). It only shrinks: H7
  // moves each file onto `log`; delete this block when the list is empty.
  {
    name: "aarvion/no-console-ratchet",
    files: [
      "src/app/api/account/addresses/route.ts",
      "src/app/api/auth/logout/route.ts",
      "src/app/api/cron/sweep/route.ts",
      "src/app/api/health/route.ts",
      "src/app/api/payments/webhook/route.ts",
      "src/app/api/prescriptions/route.ts",
      "src/app/dev/styleguide/page.tsx",
      "src/server/auth/login.ts",
      "src/server/files/sweep.ts",
      "src/server/http.ts",
      "src/server/notifications/send.ts",
      "src/server/orders/customer.ts",
      "src/server/orders/http.ts",
      "src/server/orders/payment.ts",
      "src/server/orders/reconcile.ts",
      "src/server/orders/refunds.ts",
      "src/server/payments/webhook-events.ts",
      "src/server/payments/webhook.ts",
      "src/server/prescriptions/upload.ts",
    ],
    rules: { "no-console": "off" },
  },
]);

export default eslintConfig;
