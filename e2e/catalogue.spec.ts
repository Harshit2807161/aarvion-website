import { expect, test } from "@playwright/test";
import { collectConsoleErrors } from "./helpers/console";

test("a product page shows the buy box, price and facts", async ({ page }) => {
  const res = await page.goto("/product/sacuwin-100");
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: "Sacuwin 100" })).toBeVisible();
  await expect(page.locator("[data-hierarchy=pack]")).toContainText(
    /Pack of 3\sstrips \(42\stablets\)/,
  );
  await expect(page.locator("[data-hierarchy=price] .stamp-mrp")).toContainText("MRP ₹1,221");
  await expect(page.locator("[data-hierarchy=price] .stamp-price")).toContainText("₹854");
  await expect(page.locator("dl.product-facts")).toContainText("Haridwar");
  await expect(page.locator("dl.product-facts")).toContainText("India");
  const photo = page.locator("#photo-1 img");
  expect(await photo.getAttribute("fetchpriority")).toBe("high");
  await expect
    .poll(() => photo.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0))
    .toBe(true);
});

test("the strength switcher moves to another strength's page", async ({ page }) => {
  await page.goto("/product/sacuwin-100");
  const nav = page.getByRole("navigation", { name: "Strengths" });
  await expect(nav.getByRole("link", { name: "100" })).toHaveAttribute("aria-current", "page");
  await nav.getByRole("link", { name: "50", exact: true }).click();
  await expect(page).toHaveURL(/\/product\/sacuwin-50$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Sacuwin 50");
});

// ensureStatic = "navigation" makes the first hit a real 404, not a streamed 200.
test("an unknown product is a 404 on the first hit with one copy of the chrome", async ({
  page,
}) => {
  const res = await page.goto("/product/nope");
  expect(res?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "We can’t find that page" })).toBeVisible();
  await expect(page.locator("header")).toHaveCount(1);
  await expect(page.locator("#q")).toHaveCount(1);
  await expect(page).toHaveTitle("Page not found · Aarvion Pharmaceuticals");
});

test("a product page has its own title, description, canonical link and one JSON-LD block", async ({
  page,
}) => {
  await page.goto("/product/sacuwin-100");
  await expect(page).toHaveTitle(
    "Sacuwin 100, Sacubitril 49 mg + Valsartan 51 mg · Aarvion Pharmaceuticals",
  );
  await expect(page.locator('meta[name="description"]')).toHaveAttribute(
    "content",
    /^MRP ₹1,221, our price ₹854\. Pack of 3 strips \(42 tablets\)\./,
  );
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    /\/product\/sacuwin-100$/,
  );
  const blocks = page.locator('script[type="application/ld+json"]');
  await expect(blocks).toHaveCount(1);
  const data = JSON.parse((await blocks.textContent())!);
  expect(data.offers.price).toBe("854.00");
  expect(data).not.toHaveProperty("aggregateRating");
});

test("robots.txt disallows everything outside production, and the sitemap lists products", async ({
  request,
}) => {
  const robots = await (await request.get("/robots.txt")).text();
  expect(robots).toMatch(/Disallow: \/\s/);
  const sitemap = await (await request.get("/sitemap.xml")).text();
  expect(sitemap).toContain("/product/sacuwin-100</loc>");
  expect(sitemap).not.toMatch(/\/(login|dev|api)\b/);
});

test("a pocket name on the home page leads to its product page", async ({ page }) => {
  await page.goto("/");
  await page.locator("#p-sacuwin-100 a.pocket-link").click();
  await expect(page).toHaveURL(/\/product\/sacuwin-100$/);
});

test.describe("category pages", () => {
  test("a live category lists its medicines with Add to cart", async ({ page }) => {
    const errors = collectConsoleErrors(page);
    const res = await page.goto("/category/cardiology");
    expect(res?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1, name: "Heart care" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Add to cart: / })).toHaveCount(9);
    await expect(page.locator("nav.catbar a[aria-current='page']")).toHaveText("Heart care");
    expect(errors()).toEqual([]);
  });

  // Every area is live since the owner's list of 2026-12-17; the coming-soon view is covered by
  // src/components/catalogue/category-view.test.tsx.
  test("the areas that went live list their medicines, placeholder packs included", async ({
    page,
  }) => {
    for (const [slug, name, count] of [
      ["gastroenterology", "Digestive care", 2],
      ["orthopaedics", "Bone and joint care", 3],
      ["urology", "Urinary care", 2],
    ] as const) {
      const res = await page.goto(`/category/${slug}`);
      expect(res?.status()).toBe(200);
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
      await expect(page.locator(".pocket")).toHaveCount(count);
      await expect(page.getByText("Coming soon")).toHaveCount(0);
    }
  });

  test("a hidden or unknown category is a 404 with one copy of the store chrome", async ({
    page,
  }) => {
    for (const slug of ["pain-management", "nope"]) {
      const res = await page.goto(`/category/${slug}`);
      expect(res?.status(), slug).toBe(404);
      await expect(
        page.getByRole("heading", { level: 1, name: "We can’t find that page" }),
      ).toBeVisible();
      await expect(page.locator("header")).toHaveCount(1);
      await expect(page.locator("#q")).toHaveCount(1);
    }
  });

  test("the home bento's Heart care tile lands on the category page", async ({ page }) => {
    await page.goto("/");
    await page.locator("#areas a[href='/category/cardiology']").click();
    await expect(page).toHaveURL(/\/category\/cardiology$/);
  });
  test("View all 5 on the home Heart care rail lands on the category page", async ({ page }) => {
    await page.goto("/");
    await page.locator("#heart-care a.rail-all").click();
    await expect(page).toHaveURL(/\/category\/cardiology$/);
  });
});
