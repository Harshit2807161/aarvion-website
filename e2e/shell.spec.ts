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

test("the header links Bulk orders at every width, without crowding the logo or the search", async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const bulk = page.locator(".sh-actions a.sh-bulk");
  const rx = page.locator(".sh-actions a.sh-rx");
  await expect(bulk).toHaveAttribute("href", "/bulk-orders");
  await expect(rx).toHaveAttribute("href", "/account/prescriptions");
  // [width, height, the words shown, the header's height]; 880px and below stacks the header (108px),
  // or keeps one 52px row in landscape.
  const states: [number, number, boolean, number][] = [
    [320, 700, true, 108],
    [360, 740, true, 108],
    [390, 844, true, 108],
    [768, 1024, true, 108],
    [880, 900, true, 108],
    [667, 375, false, 52],
    [844, 390, true, 52],
    [881, 900, false, 72],
    [932, 430, false, 72],
    [959, 900, false, 72],
    [960, 900, false, 72],
    [1024, 900, false, 72],
    [1199, 900, false, 72],
    [1200, 900, true, 72],
    [1280, 900, true, 72],
    [1440, 900, true, 72],
  ];
  for (const [width, height, labelled, headH] of states) {
    await page.setViewportSize({ width, height });
    // Phones and tablets draw their scrollbar over the page; base.css reserves a gutter for others.
    await page.evaluate((touch) => {
      document.documentElement.style.scrollbarGutter = touch ? "auto" : "";
    }, width <= 880);
    const at = `at ${width} x ${height}`;
    await expect(bulk, at).toBeVisible();
    await expect(bulk.locator(".bulk-label"), at).toBeVisible({ visible: labelled });
    await expect(bulk, at).toHaveAccessibleName("Bulk orders");
    await expect(rx, at).toBeVisible({ visible: width > 880 });
    const m = await page.evaluate(() => {
      const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      const input = document.querySelector<HTMLInputElement>(".search-pill input")!;
      const link = box(".sh-bulk");
      // The nearest thing on its left: Upload prescription, or on a phone the logo.
      const upload = box(".sh-rx");
      const left = upload.width ? upload : box(".brand-logo");
      const x = link.left + link.width / 2;
      const hit = (y: number) => !!document.elementFromPoint(x, y)?.closest(".sh-bulk");
      const middle = link.top + link.height / 2;
      return {
        headH: Math.round(box(".store-head").height),
        overflow: document.documentElement.scrollWidth - innerWidth,
        // The placeholder must fit its field, so measure its text in the input's own font.
        placeholderW: (() => {
          const ctx = document.createElement("canvas").getContext("2d")!;
          ctx.font = getComputedStyle(input).font;
          return Math.ceil(ctx.measureText(input.placeholder).width);
        })(),
        inputW: input.clientWidth,
        gapLeft: link.left - left.right,
        gapRight: box(".sh-acct").left - link.right,
        tap44: hit(middle - 21) && hit(middle + 21),
      };
    });
    expect(m.overflow, at).toBeLessThanOrEqual(0);
    expect(m.headH, at).toBe(headH);
    // (A phone's full-width search is too narrow for its placeholder at 320px, with or without the link.)
    if (width > 320) expect(m.inputW, at).toBeGreaterThanOrEqual(m.placeholderW);
    expect(m.gapLeft, at).toBeGreaterThanOrEqual(width > 880 ? 6 : 10);
    expect(m.gapRight, at).toBeGreaterThanOrEqual(4);
    expect(m.tap44, at).toBe(true);
  }
});

test("a tap on Bulk orders in the phone header opens the form", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/legal/terms");
  await page.locator(".sh-actions a.sh-bulk").click();
  await expect(page).toHaveURL(/\/bulk-orders$/);
  await expect(page.getByRole("heading", { level: 1, name: "Bulk orders" })).toBeVisible();
});
