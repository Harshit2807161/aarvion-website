import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/site-url";
import { getSiteEnv } from "@/server/env";

/**
 * Production allows crawling except the API, the dev routes, the login page and the staff admin. Every other
 * environment (preview, development, unset) disallows everything, so a preview deploy is never
 * indexed. Production without a valid APP_URL throws (siteUrl), failing the build.
 */
export default function robots(): MetadataRoute.Robots {
  if (getSiteEnv().vercelEnv !== "production") return { rules: { userAgent: "*", disallow: "/" } };
  const base = siteUrl();
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/api/", "/dev/", "/login", "/admin"] },
    sitemap: new URL("/sitemap.xml", base).href,
  };
}
