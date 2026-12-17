import { afterEach, describe, expect, it, vi } from "vitest";
import { publicCatalogue } from "../../tests/helpers/catalogue";
import { CATEGORY_LIST } from "@/server/catalogue/categories";

// Every area is live in the seed, so the test makes Urinary care coming soon (with no products,
// as the queries return it) to check that a coming-soon category stays out of the sitemap.
const CATEGORIES = CATEGORY_LIST.map((c) =>
  c.slug === "urology" ? { ...c, status: "coming_soon" as const } : c,
);
vi.mock("@/lib/catalogue/cached", () => ({
  getCachedProducts: async () => publicCatalogue().filter((p) => p.category !== "urology"),
  getCachedCategories: async () => CATEGORIES.filter((c) => c.status !== "hidden"),
}));

import robots from "./robots";
import sitemap from "./sitemap";

afterEach(() => vi.unstubAllEnvs());

describe("sitemap", () => {
  it("lists the home page, live categories, products, policies and contact, as absolute URLs", async () => {
    vi.stubEnv("APP_URL", "https://aarvion.example");
    const urls = (await sitemap()).map((e) => e.url);
    const live = CATEGORIES.filter((c) => c.status === "live");
    const listed = publicCatalogue().filter((p) => p.category !== "urology");
    expect(urls).toHaveLength(1 + live.length + listed.length + 6 + 1);
    expect(urls).toContain("https://aarvion.example/");
    expect(urls).toContain("https://aarvion.example/product/sacuwin-100");
    expect(urls).toContain("https://aarvion.example/category/cardiology");
    expect(urls).toContain("https://aarvion.example/legal/privacy");
    expect(urls).toContain("https://aarvion.example/contact");
    expect(new Set(urls).size).toBe(urls.length);
  });

  it("leaves out coming-soon and hidden categories, login, dev, api, cart and account", async () => {
    const urls = (await sitemap()).map((e) => e.url);
    expect(urls.filter((u) => /\/(login|dev|api|cart|account)|urology|pain/.test(u))).toEqual([]);
  });

  it("fails in production without a valid APP_URL", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("APP_URL", "");
    await expect(sitemap()).rejects.toThrow(/APP_URL/);
  });
});

describe("robots", () => {
  it("allows crawling in production except the API, dev routes, login and the staff admin, and names the sitemap", () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("APP_URL", "https://aarvion.example");
    expect(robots()).toEqual({
      rules: { userAgent: "*", allow: "/", disallow: ["/api/", "/dev/", "/login", "/admin"] },
      sitemap: "https://aarvion.example/sitemap.xml",
    });
  });

  it.each(["preview", "development", ""])("disallows everything when VERCEL_ENV is %j", (env) => {
    vi.stubEnv("VERCEL_ENV", env);
    expect(robots()).toEqual({ rules: { userAgent: "*", disallow: "/" } });
  });

  it("throws in production without a valid APP_URL, so the build fails", () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("APP_URL", "");
    expect(() => robots()).toThrow(/APP_URL/);
  });
});
