import { expect, test } from "@playwright/test";
import { collectConsoleErrors } from "./helpers/console";

test("an unknown URL is a 404 inside the store chrome", async ({ page }) => {
  const errors = collectConsoleErrors(page);
  const res = await page.goto("/no-such-page");
  expect(res?.status()).toBe(404);
  await expect(
    page.getByRole("heading", { level: 1, name: "We can’t find that page" }),
  ).toBeVisible();
  await expect(page.locator("[data-announce]")).toBeVisible();
  await expect(page.locator("header[data-store-head]")).toBeVisible();
  await expect(page.locator("nav.catbar")).toBeVisible();
  await expect(page.locator("footer#contact")).toBeVisible();
  const legal = page.locator(".foot-legal dd");
  await expect(legal).toHaveText(["WLF21B2025DL000397", "07AROPK1998E1ZD"]);
  await page.setViewportSize({ width: 390, height: 844 });
  const contact = page.locator(".foot-col", { hasText: "@" });
  expect(await contact.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  await expect(page.locator("#live")).toHaveCount(1);
  expect(errors()).toEqual([]);
});

test("the footer never breaks the licence number, the GSTIN or the email inside", async ({
  page,
}) => {
  await page.goto("/contact");
  for (const width of [320, 360, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const values = await page.locator("footer .foot-dl dd").evaluateAll((all) =>
      all.map((dd) => {
        const text = document.createRange();
        text.selectNodeContents(dd);
        const lines = text.getClientRects().length;
        return {
          text: dd.textContent,
          lines,
          inside: text.getBoundingClientRect().right <= innerWidth,
        };
      }),
    );
    expect(values.length).toBeGreaterThanOrEqual(4); // phone, email, licence, GSTIN (no hours since 2026-12-20)
    for (const v of values) expect(v, `at ${width}px`).toMatchObject({ lines: 1, inside: true });
  }
});
