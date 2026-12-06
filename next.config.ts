import type { NextConfig } from "next";
import { securityHeaderRules } from "./src/config/security-headers";

// Read once at config load (build time): `next dev` adds what HMR needs to the document CSPs,
// and a Vercel build adds upgrade-insecure-requests. See src/config/security-headers.ts.
const headerEnv = {
  dev: process.env.NODE_ENV === "development",
  onVercel: Boolean(process.env.VERCEL_ENV),
};

const nextConfig: NextConfig = {
  // `next dev` would otherwise insert its own agent-rules block into AGENTS.md; this repo keeps
  // its own. (Setting it false also removes the block on the next `next dev`.)
  agentRules: false,
  cacheComponents: true,
  partialPrefetching: true,
  // pdf-lib runs only in the PDF check's worker thread (src/server/prescriptions/pdf-scan.ts): kept
  // external so the worker can import it at run time and file tracing copies it into the function.
  serverExternalPackages: ["pdf-lib"],
  images: { formats: ["image/avif", "image/webp"], qualities: [70, 75, 85] },
  poweredByHeader: false,
  headers: async () => securityHeaderRules(headerEnv),
};

export default nextConfig;
