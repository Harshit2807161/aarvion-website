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

test("the header's Bulk orders link sits beside Upload prescription and never crowds the search", async ({
  page,
}) => {
  await page.goto("/");
  const bulk = page.locator(".sh-actions a.sh-bulk");
  await expect(bulk).toHaveAttribute("href", "/bulk-orders");
  await expect(page.locator(".sh-actions a.sh-rx")).toHaveAttribute(
    "href",
    "/account/prescriptions",
  );
  // [width, link shown, label shown]; 880px and below stacks the header (108px).
  const states: [number, boolean, boolean][] = [
    [320, false, false],
    [360, false, false],
    [390, false, false],
    [768, false, false],
    [959, false, false],
    [960, true, false],
    [1024, true, false],
    [1199, true, false],
    [1200, true, true],
    [1280, true, true],
    [1440, true, true],
  ];
  for (const [width, shown, labelled] of states) {
    await page.setViewportSize({ width, height: 900 });
    const at = `at ${width}px`;
    if (shown) {
      await expect(bulk, at).toBeVisible();
      await expect(bulk.locator(".bulk-label"), at).toBeVisible({ visible: labelled });
      await expect(bulk, at).toHaveAccessibleName("Bulk orders");
    } else {
      await expect(bulk, at).toBeHidden();
    }
    const m = await page.evaluate(() => {
      const head = document.querySelector(".store-head")!.getBoundingClientRect();
      const input = document.querySelector<HTMLInputElement>(".search-pill input")!;
      const rx = document.querySelector(".sh-rx")!.getBoundingClientRect();
      const b = document.querySelector(".sh-bulk")!.getBoundingClientRect();
      return {
        headH: Math.round(head.height),
        overflow: document.documentElement.scrollWidth - innerWidth,
        // The placeholder must fit its field, so measure its text in the input's own font.
        placeholderW: (() => {
          const ctx = document.createElement("canvas").getContext("2d")!;
          ctx.font = getComputedStyle(input).font;
          return Math.ceil(ctx.measureText(input.placeholder).width);
        })(),
        inputW: input.clientWidth,
        gap: b.width ? b.left - rx.right : null,
      };
    });
    expect(m.overflow, at).toBeLessThanOrEqual(0);
    expect(m.headH, at).toBe(width <= 880 ? 108 : 72);
    // (A phone's full-width search already clips its placeholder at 320px: not this change.)
    if (width > 880) expect(m.inputW, at).toBeGreaterThanOrEqual(m.placeholderW);
    if (shown) expect(m.gap, at).toBeGreaterThanOrEqual(6);
  }
});
