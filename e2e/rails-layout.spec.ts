import { expect, test } from "@playwright/test";

/**
 * The home rails' foil strip is as long as its pockets (`width: fit-content`), and every pocket is
 * an inline-size container (`container: pocket / inline-size`). Size containment makes a pocket's
 * natural width ignore its content, so Safari and Firefox measured each pocket as 0 px and the
 * strip shrank to its padding, hiding the whole row, while Chromium fell back to the flex basis.
 * The rail holds each pocket at its width (`min-width: var(--pw)`), which every engine honours.
 * Chromium runs this in `e2e`; Firefox and WebKit run it in `e2e-browsers`.
 */
for (const width of [768, 1280]) {
  test.describe(`home rails at ${width}`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("every rail strip is as wide as its pockets, up to the width of the page", async ({
      page,
    }) => {
      await page.goto("/");
      const rails = await page.locator(".rail-strip").evaluateAll((strips) =>
        strips.map((strip) => {
          const style = getComputedStyle(strip);
          const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
          const pockets = [...strip.querySelectorAll(".rail-row > .pocket")];
          return {
            name: strip.closest("section")?.querySelector("h2")?.textContent?.trim() ?? "",
            row: strip.querySelector(".rail-row")?.getBoundingClientRect().width ?? 0,
            pockets: pockets.reduce((sum, pocket) => sum + pocket.getBoundingClientRect().width, 0),
            room: (strip.parentElement?.getBoundingClientRect().width ?? 0) - padding,
          };
        }),
      );
      expect(rails.length).toBeGreaterThan(0);
      for (const rail of rails) {
        expect.soft(rail.pockets, `${rail.name} has pockets`).toBeGreaterThan(0);
        expect
          .soft(rail.row, `${rail.name} row width`)
          .toBeGreaterThanOrEqual(Math.min(rail.pockets, rail.room) - 1);
      }
    });
  });
}

/**
 * The arrows appear once the strip has been measured. "View all" must not move then: a tap that
 * starts while the page wakes up would land beside it and be lost. Without script the arrows never
 * show, which is the page as it was first painted.
 */
test("View all stays where it was first painted once the arrows show", async ({
  page,
  browser,
  baseURL,
}) => {
  const viewport = { width: 1280, height: 900 };
  const place = (p: typeof page) =>
    p.locator("#heart-care .rail-all").evaluate((a) => {
      const head = a.closest(".rail-head")!.getBoundingClientRect();
      const box = a.getBoundingClientRect();
      return { x: Math.round(box.x), fromRight: Math.round(Math.abs(head.right - box.right)) };
    });

  const still = await browser.newContext({ javaScriptEnabled: false, viewport, baseURL });
  const first = await still.newPage();
  await first.goto("/");
  await expect(first.locator("#heart-care .rail-arrows")).toBeHidden();

  await page.setViewportSize(viewport);
  await page.goto("/");
  await expect(page.locator("#heart-care .rail-arrows")).toBeVisible({ timeout: 15_000 });
  // Polled: each page settles when its fonts have loaded.
  await expect
    .poll(async () => ({
      ...(await place(page)),
      moved: (await place(page)).x - (await place(first)).x,
    }))
    .toMatchObject({ fromRight: 0, moved: 0 });
  await still.close();
});
