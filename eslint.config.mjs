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
    // pdf.js, copied from node_modules at build time (scripts/copy-pdfjs.ts):
    "public/admin-viewer/pdfjs/**",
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
]);

export default eslintConfig;
