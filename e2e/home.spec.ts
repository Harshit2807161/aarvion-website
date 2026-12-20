import { expect, test, type Page } from "@playwright/test";
import { collectConsoleErrors } from "./helpers/console";

const hero = (page: Page) => page.locator("section.hero");
const dot = (page: Page, n: number) => page.locator(".hero-dot").nth(n - 1);

test.describe("home banner with motion at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 }, reducedMotion: "no-preference" });

  test("moves from slide 1 to slide 2 within 7 s of starting, with no console or page error", async ({
    page,
  }) => {
    const errors = collectConsoleErrors(page);
    await page.goto("/");
    await expect(hero(page)).toHaveClass(/is-auto/);
    await expect(dot(page, 1)).toHaveAttribute("aria-current", "true");
    // Polled every frame: expect's back-off polls once a second by then, which would see the
    // 6 s advance only near the 7 s bound.
    await page.waitForFunction(
      () => document.querySelectorAll(".hero-dot")[1]?.getAttribute("aria-current") === "true",
      null,
      { timeout: 7_000 },
    );
    await expect(dot(page, 1)).not.toHaveAttribute("aria-current");
    expect(errors()).toEqual([]);
  });

  test("holds while the pointer is over the banner", async ({ page }) => {
    await page.goto("/");
    await expect(hero(page)).toHaveClass(/is-auto/);
    await page.locator(".hero-track").hover();
    await expect(hero(page)).toHaveClass(/is-held/);
    await page.waitForTimeout(8_000);
    await expect(dot(page, 1)).toHaveAttribute("aria-current", "true");
  });

  test("Next, focused from the keyboard, shows slide 2 on Enter", async ({ page }) => {
    await page.goto("/");
    await expect(hero(page)).toHaveClass(/is-ready/);
    await page.getByRole("button", { name: "Next slide" }).focus();
    await page.keyboard.press("Enter");
    await expect(dot(page, 2)).toHaveAttribute("aria-current", "true");
    await expect(page.getByRole("group", { name: "2 of 4" })).toHaveClass(/is-current/);
    await expect(
      page.getByRole("heading", { name: "Eye drops, delivered to your door" }),
    ).toBeVisible();
  });
});

test.describe("home banner under reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("stays on slide 1 and hides the pause control", async ({ page }) => {
    await page.goto("/");
    await expect(hero(page)).toHaveClass(/is-ready/);
    await page.waitForTimeout(7_000);
    await expect(dot(page, 1)).toHaveAttribute("aria-current", "true");
    await expect(page.locator("[data-play]")).toBeHidden();
  });
});

test.describe("home banner on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("scrolls horizontally with snap, the next card peeking, slide 1 the eager LCP", async ({
    page,
  }) => {
    await page.goto("/");
    const track = page.locator(".hero-track");
    const style = await track.evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        overflowX: s.overflowX,
        snap: s.scrollSnapType,
        scrolls: el.scrollWidth > el.clientWidth,
      };
    });
    expect(style).toEqual({ overflowX: "auto", snap: "x mandatory", scrolls: true });
    const second = await page.getByRole("group", { name: "2 of 4" }).boundingBox();
    expect(second!.x).toBeLessThan(390);
    const lead = page.locator(".slide").first().locator("img");
    await expect(lead).toHaveAttribute("fetchpriority", "high");
    await expect(lead).toHaveAttribute("loading", "eager");
    await expect
      .poll(() => lead.evaluate((img: HTMLImageElement) => img.currentSrc))
      .toMatch(/sacuwin-m-[0-9a-f]{8}\.webp/);
  });
});

test("no category tile's text or arrow sits on its packs, at any width", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.locator("#areas").scrollIntoViewIfNeeded();
  for (const width of [360, 390, 721, 900, 1100, 1101, 1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    // Heart care's packs are tilted, so their boxes are wider than the packs: not measured here.
    const hits = await page.locator("#areas a.tile:not(.tile-cardio)").evaluateAll((tiles) =>
      tiles.flatMap((tile) => {
        const packs = [...tile.querySelectorAll(".ta")].map((i) => i.getBoundingClientRect());
        const on = (a: DOMRect) =>
          a.width > 0 &&
          packs.some(
            (b) =>
              a.left < b.right - 1 &&
              b.left < a.right - 1 &&
              a.top < b.bottom - 1 &&
              b.top < a.bottom - 1,
          );
        const name = tile.querySelector(".tile-name")!.textContent;
        const lines = [...tile.querySelectorAll(".tile-name, .tile-count, .tile-list")].flatMap(
          (el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            return [...range.getClientRects()];
          },
        );
        const arrow = tile.querySelector(".tile-go")!.getBoundingClientRect();
        return [lines.some(on) && `${name}: text`, on(arrow) && `${name}: arrow`].filter(Boolean);
      }),
    );
    expect(hits, `at ${width}px`).toEqual([]);
  }
});

test("the Eye care tile's three packs sit inside the tile on phones", async ({ page }) => {
  for (const width of [360, 430]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    const tile = page.locator(".tile-eye .tile-in");
    await tile.scrollIntoViewIfNeeded();
    // Each pack: loaded, and at least 8px from the tile's sides and bottom and the list above.
    const packs = () =>
      tile.evaluate((el) => {
        const t = el.getBoundingClientRect();
        const list = el.querySelector(".tile-list")!.getBoundingClientRect();
        return [...el.querySelectorAll<HTMLImageElement>("img.ta")].map((img) => {
          const r = img.getBoundingClientRect();
          const room = [
            r.left - t.left,
            t.right - r.right,
            t.bottom - r.bottom,
            r.top - list.bottom,
          ];
          return img.naturalWidth > 0 && Math.min(...room) >= 8;
        });
      });
    await expect.poll(packs, { message: `at ${width}px` }).toEqual([true, true, true]);
  }
});
