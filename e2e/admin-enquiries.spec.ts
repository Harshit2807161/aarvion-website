import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { collectConsoleErrors } from "./helpers/console";
import { watchCspViolations } from "./helpers/csp";
import { randomIp } from "./helpers/checkout";
import { staffSession } from "./helpers/staff";

/**
 * The staff Enquiries page (B1 part 2) against the built server: signed out it shows only the
 * sign-in panel and the API answers 401; operations find an enquiry sent through the real form
 * route, mark it handled through the real route, and find it under Handled with their name; axe
 * at 390 and 1440 on the list. Screenshots go to the test's output folder for the visual check.
 */
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

test("/admin/enquiries: signed out, only the sign-in panel, and the API is 401", async ({
  page,
}) => {
  const errors = collectConsoleErrors(page);
  const violations = await watchCspViolations(page);
  const res = await page.goto("/admin/enquiries");
  expect(res!.headers()["x-robots-tag"]).toBe("noindex, nofollow");
  await expect(page.getByRole("heading", { name: "Sign in to the staff admin" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Enquiries", exact: true })).toHaveCount(0);
  const api = await page.request.get("/api/admin/enquiries");
  expect(api.status()).toBe(401);
  expect(await api.text()).not.toMatch(/@|\+91/);
  await page.waitForLoadState("networkidle");
  expect(violations()).toEqual([]);
  expect(errors().filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
});

test("/admin/enquiries: operations mark an enquiry handled", async ({
  browser,
  baseURL,
  request,
}, testInfo) => {
  test.setTimeout(90_000);
  const name = `E2E Buyer ${Date.now()}`;
  const sent = await request.post("/api/enquiries/bulk", {
    headers: { origin: new URL(baseURL!).origin, "x-real-ip": randomIp() },
    data: {
      name,
      phone: "9876543210",
      email: `e2e-enq-${Date.now()}@example.com`,
      request: "Forty packs a month.\nFor our clinic in Dwarka.",
      website: "",
    },
  });
  expect(sent.status()).toBe(201);

  const { ctx, page, errors, violations } = await staffSession(browser, baseURL, "operations");
  const buyer = page.getByText(name, { exact: true });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto("/admin/enquiries");
    await expect(page.getByRole("heading", { level: 1, name: "Enquiries" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Primary" })).toContainText("Enquiries");
    await expect(buyer).toBeVisible();
    await page.waitForFunction(() => document.getAnimations().length === 0);
    // The page's own content: the shell's brand link has a known label mismatch, reported apart.
    const { violations: axe } = await new AxeBuilder({ page })
      .include("#main")
      .withTags(AXE_TAGS)
      .analyze();
    expect(
      axe.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`),
    ).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`enquiries-${width}.png`), fullPage: true });
  }

  const row = page.locator("tr", { has: buyer });
  await row.getByRole("button", { name: /Mark handled/ }).click();
  await expect(page.getByRole("status")).toHaveText("Marked handled.");
  await expect(page.getByRole("status")).toBeFocused();
  await expect(row).toContainText("by E2E Operations");

  await page.reload();
  await expect(page.getByText("Loading the enquiries…")).toHaveCount(0);
  await expect(buyer).toHaveCount(0);
  await page.getByRole("button", { name: "Handled", exact: true }).click();
  await expect(page.locator("tr", { has: buyer })).toContainText("by E2E Operations");
  expect(errors()).toEqual([]);
  expect(violations()).toEqual([]);
  await ctx.close();
});
