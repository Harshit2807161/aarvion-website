import { expect, it } from "vitest";
import config from "../next.config.ts";
import { securityHeaderRules } from "../src/config/security-headers.ts";
import { headerValues } from "../tests/helpers/next-header-match.ts";

// Cache Components with Partial Prefetching, as the Next 16 docs recommend for new apps (unset
// logs a warning on every build); image qualities listed so 70 and 85 are not coerced to 75 [C10].
// agentRules: false stops `next dev` inserting a Next agent-rules block into AGENTS.md.
// pdf-lib stays external so file tracing ships it beside the PDF worker asset (docs/dev/deploy.md).
// poweredByHeader: false drops X-Powered-By; headers() serves src/config/security-headers.ts.
it("pins the Next config", () => {
  const { headers, ...rest } = config;
  expect(rest).toEqual({
    cacheComponents: true,
    partialPrefetching: true,
    images: { formats: ["image/avif", "image/webp"], qualities: [70, 75, 85] },
    agentRules: false,
    serverExternalPackages: ["pdf-lib"],
    poweredByHeader: false,
  });
  expect(typeof headers).toBe("function");
});

it("serves the security header table as is", async () => {
  // The test env: NODE_ENV=test (not `next dev`) and no VERCEL_ENV.
  expect(await config.headers!()).toEqual(securityHeaderRules({ dev: false, onVercel: false }));
});

it("sends X-Robots-Tag noindex, nofollow for /admin/orders and /api/admin/me, and not for the store", async () => {
  const rules = await config.headers!();
  for (const path of ["/admin/orders", "/api/admin/me"])
    expect(headerValues(rules, path).get("x-robots-tag")).toEqual(["noindex, nofollow"]);
  expect(headerValues(rules, "/product/sacuwin-100").has("x-robots-tag")).toBe(false);
});
