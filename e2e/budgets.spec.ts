import { expect, test, type Browser, type Page } from "@playwright/test";
import {
  emulateMobile,
  measureLcp,
  readCls,
  resourceBytes,
  scriptBytes,
  scriptUrls,
  watchCls,
} from "./helpers/perf";

/**
 * Home performance budgets (UI plan, Performance budgets). The LCP element is banner slide 1:
 * eager with fetchPriority high, never a preload. The only image the HTML preloads is the header
 * logo (the footer logo is lazy). Thresholds are the plan's; if one fails, fix the page.
 */
const SLOW_START = { timeout: 60_000 };

/** One unthrottled visit in its own context, so the server's image cache is warm but the browser's is not. */
async function warm(
  browser: Browser,
  viewport: { width: number; height: number },
  dpr: number,
  path = "/",
) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: dpr });
  const page = await ctx.newPage();
  await page.goto(path, { waitUntil: "load" });
  await ctx.close();
}

/** Print the measured first-load bytes (and the headroom) so a run's log records them for the ratchet. */
function logFirstLoad(path: string, total: number, count: number, budget: number) {
  const line = `first-load JS ${path}: ${total} B over ${count} scripts, budget ${budget} B, headroom ${budget - total} B`;
  console.log(line);
  test.info().annotations.push({ type: "first-load JS", description: line });
}

/**
 * Text that only account code carries: the account API client's paths and the address book's route
 * (`ACCOUNT_ROUTES` has it, the store's `ROUTES` does not). The account-isolation unit test guards
 * the imports; this checks what the build actually shipped (P12 review I2).
 */
const ACCOUNT_MARKERS = ["/api/account/", "/account/addresses"];

/** Fails if any first-load script of the page holds account code; logs the chunk list either way. */
async function expectNoAccountCode(page: Page, path: string) {
  const urls = await scriptUrls(page);
  const line = `first-load chunks ${path} (${urls.length}): ${urls.map((u) => new URL(u).pathname).join(", ")}`;
  console.log(line);
  test.info().annotations.push({ type: "first-load chunks", description: line });
  // A check that read nothing must not pass: at least one chunk, and every one fetched.
  expect(urls.length).toBeGreaterThan(0);
  const hits: string[] = [];
  for (const url of urls) {
    const res = await page.request.get(url);
    expect(res.ok(), `${new URL(url).pathname} answered ${res.status()}`).toBe(true);
    const body = await res.text();
    for (const marker of ACCOUNT_MARKERS) {
      if (body.includes(marker)) hits.push(`${new URL(url).pathname} holds "${marker}"`);
    }
  }
  expect(hits).toEqual([]);
}

async function lcpAfterWarmVisit(browser: Browser, page: Page, w: number, h: number, dpr: number) {
  await warm(browser, { width: w, height: h }, dpr);
  if (w < 720) await emulateMobile(page);
  await page.goto("/", { waitUntil: "load" });
  return measureLcp(page);
}

for (const [w, h, dpr] of [
  [390, 844, 2],
  [1440, 900, 1],
] as const) {
  test.describe(`home at ${w}`, () => {
    test.use({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });

    test("LCP is banner slide 1, eager, under 2.5 s", async ({ browser, page }) => {
      test.setTimeout(SLOW_START.timeout);
      const lcp = await lcpAfterWarmVisit(browser, page, w, h, dpr);
      expect(lcp.tag).toBe("IMG");
      expect(lcp.src).toContain("banners");
      expect(lcp.lazy).toBe(false);
      expect(lcp.ms).toBeLessThan(2500);
    });

    for (const reducedMotion of ["no-preference", "reduce"] as const) {
      test(`CLS stays under 0.1 with motion ${reducedMotion}`, async ({ browser }) => {
        const ctx = await browser.newContext({
          viewport: { width: w, height: h },
          deviceScaleFactor: dpr,
          reducedMotion,
        });
        const page = await ctx.newPage();
        await watchCls(page);
        await page.goto("/", { waitUntil: "load" });
        await page.waitForTimeout(1500);
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await page.waitForTimeout(500);
        expect(await readCls(page)).toBeLessThan(0.1);
        await ctx.close();
      });
    }
  });
}

test.describe("home on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("slide 1's image is at most 60 kB", async ({ page }) => {
    await page.goto("/", { waitUntil: "load" });
    const { src } = await measureLcp(page);
    const [entry] = await resourceBytes(
      page,
      new RegExp(src.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
    expect(entry, "slide 1's image is a resource").toBeDefined();
    expect(entry!.bytes).toBeLessThanOrEqual(60_000);
  });
});

test.describe("home on a phone without JavaScript", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    javaScriptEnabled: false,
  });

  test("the swipeable cards 2 to 4 show a loaded picture, not a blank box", async ({ page }) => {
    await page.goto("/", { waitUntil: "load" });
    for (const n of [2, 3, 4]) {
      const card = page.getByRole("group", { name: `${n} of 4` });
      await card.scrollIntoViewIfNeeded();
      const img = card.locator("img[src]");
      await expect(img).toHaveCount(1);
      await expect
        .poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0))
        .toBe(true);
    }
  });
});

test.describe("home loading", () => {
  for (const [w, h, dpr] of [
    [1280, 720, 1],
    [390, 844, 2],
  ] as const) {
    test(`requests none of slides 2 to 4 before load at ${w}`, async ({ browser }) => {
      const ctx = await browser.newContext({
        viewport: { width: w, height: h },
        deviceScaleFactor: dpr,
      });
      const page = await ctx.newPage();
      const early: string[] = [];
      let loaded = false;
      page.on("request", (r) => {
        if (!loaded && /banners(%2F|\/)(eye|rx|delivery)/.test(r.url())) early.push(r.url());
      });
      page.on("load", () => (loaded = true));
      await page.goto("/", { waitUntil: "load" });
      expect(early).toEqual([]);
      await ctx.close();
    });
  }

  test("preloads the header logo as its only image and loads exactly the 3 self-hosted fonts", async ({
    page,
  }) => {
    const fonts: string[] = [];
    page.on("request", (r) => {
      if (r.resourceType() === "font") fonts.push(r.url());
    });
    const res = await page.goto("/", { waitUntil: "load" });
    const links = (res!.headers()["link"] ?? "").split(/,\s*(?=<)/);
    const images = links.filter((l) => /as="?image"?/.test(l));
    expect(images).toHaveLength(1);
    expect(images[0]).toContain("/brand/aarvion-logo.svg");
    // React 19 moves preloads into <head> once the header is full: none may be an image there.
    const headImages = await page.evaluate(() =>
      [...document.querySelectorAll('head link[rel="preload"][as="image"]')].map((l) =>
        l.getAttribute("href"),
      ),
    );
    expect(headImages.filter((h) => !h?.includes("/brand/aarvion-logo.svg"))).toEqual([]);
    // src/fonts holds three subsets (Host Grotesk, Geist, Geist Mono); the plan said four.
    expect(fonts).toHaveLength(3);
    for (const f of fonts) {
      expect(new URL(f).pathname).toMatch(/^\/_next\/static\/media\/.+\.woff2$/);
    }
    expect(fonts.some((f) => /googleapis|gstatic/.test(f))).toBe(false);
    const covered = await page.evaluate(async () => {
      await document.fonts.ready;
      // The primary family only: next/font adds a metric "Fallback" face to the stack that is
      // never downloaded, so checking the whole stack would always report an unloaded face.
      const stack = getComputedStyle(document.querySelector(".stamp-price")!).fontFamily;
      return document.fonts.check(`600 34px ${stack.split(",")[0]}`, "₹387");
    });
    expect(covered).toBe(true);
  });

  test.describe("under reduced motion", () => {
    test.use({ reducedMotion: "reduce" });

    test("the banner's current slide is unchanged after 7 s", async ({ page }) => {
      await page.goto("/", { waitUntil: "load" });
      const current = () =>
        page.locator(".hero-dot[aria-current='true']").getAttribute("aria-label");
      const first = await current();
      await page.waitForTimeout(7_000);
      expect(await current()).toBe(first);
    });
  });
});

// First-load JS on `/`, gzipped. The plan's original 150 kB target was replaced by this ratchet (2026-11-27):
// React DOM 73, Next's client 47, the app and runtime about 45. It can only get smaller; never raise it.
// History: 175,000 -> about 174,150 (2026-11-28, 173,549 B measured plus about 600 B) -> raised to
// 174,400 as a recorded exception (D14 C1, docs/decisions/rulings.md) -> recovered by H15 to the
// measured 165,235 B plus 600 B. H15 took tailwind-merge (8.7 kB) off the first-load path (`cx`
// instead of `cn` in every store component, src/lib/cx.ts); the audit, chunk by chunk, is
// docs/dev/performance.md. CI reads about 230 B above a local build; the test logs its measurement.
const HOME_JS_BUDGET_BYTES = 165_835;

// Both first-load JS tests warm the server first, in a fresh context (as the LCP tests do), so the
// measured visit is a warm one in a cold browser. The first request after `next start` can load a
// script that later visits do not (measured 2026-11-27: the product page read 170,855 B cold and
// 169,590 B warm, on main), which put the product ratchet over 170 kB on the first attempt and
// left the test passing only on CI's single retry, marked flaky.
test("first-load JS on / stays within its ratchet (165,835 B)", async ({ browser, page }) => {
  await warm(browser, { width: 1280, height: 720 }, 1);
  await page.goto("/", { waitUntil: "load" });
  const { total, count } = await scriptBytes(page);
  logFirstLoad("/", total, count, HOME_JS_BUDGET_BYTES);
  await expectNoAccountCode(page, "/");
  // A floor, so a measurement that reads nothing cannot pass.
  expect(count).toBeGreaterThan(5);
  expect(total).toBeGreaterThan(50_000);
  expect(total).toBeLessThanOrEqual(HOME_JS_BUDGET_BYTES);
});

// Product page budgets (UI plan, Performance budgets). First-load JS is a ratchet, like `/`'s:
// the plan's target is 150 kB; the route ships about 161 kB, all of it shared framework and chrome,
// none of it the product page's own code (React DOM 73 kB, Next's client 47 kB, the router chunks,
// the header search island, the cart store and the toaster). It can only get smaller; never raise it.
// History: 170,000 -> about 169,900 (2026-11-28, 169,302 B measured plus about 600 B) -> raised to 170,150
// as a recorded exception (O18 A, docs/decisions/rulings.md) -> recovered by H15 to the measured
// 160,978 B plus 600 B (the same tailwind-merge trim as `/`'s). CI reads about 230 B above local.
const PRODUCT = "/product/sacuwin-100";
const PRODUCT_JS_BUDGET_BYTES = 161_578;

test.describe("product page on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("first-load JS stays within its ratchet (161,578 B)", async ({ browser, page }) => {
    await warm(browser, { width: 390, height: 844 }, 2, PRODUCT);
    await page.goto(PRODUCT, { waitUntil: "load" });
    const { total, count } = await scriptBytes(page);
    logFirstLoad(PRODUCT, total, count, PRODUCT_JS_BUDGET_BYTES);
    await expectNoAccountCode(page, PRODUCT);
    expect(count).toBeGreaterThan(5);
    expect(total).toBeGreaterThan(50_000);
    expect(total).toBeLessThanOrEqual(PRODUCT_JS_BUDGET_BYTES);
  });

  test("LCP is the first gallery photo, eager, under 2.5 s", async ({ browser, page }) => {
    test.setTimeout(SLOW_START.timeout);
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
    });
    // A visit in a fresh context warms the server and the image optimizer, not this browser's cache.
    const first = await ctx.newPage();
    await first.goto(PRODUCT, { waitUntil: "load" });
    await ctx.close();
    await emulateMobile(page);
    await page.goto(PRODUCT, { waitUntil: "load" });
    const lcp = await measureLcp(page);
    expect(lcp.tag).toBe("IMG");
    expect(lcp.lazy).toBe(false);
    expect(lcp.ms).toBeLessThan(2500);
    const photo = page.locator("#photo-1 img");
    expect(await photo.evaluate((i: HTMLImageElement) => i.currentSrc)).toBe(lcp.src);
  });

  test("the gallery photo is served as AVIF", async ({ page }) => {
    // The browser's own request for photo 1 (its Accept header), not one this test builds.
    const photo = page.waitForResponse(
      (r) => r.url().includes("/_next/image") && r.request().resourceType() === "image",
    );
    await page.goto(PRODUCT, { waitUntil: "load" });
    expect((await photo).headers()["content-type"]).toBe("image/avif");
  });

  test("CLS stays under 0.1", async ({ browser }) => {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
    });
    const page = await ctx.newPage();
    await watchCls(page);
    await page.goto(PRODUCT, { waitUntil: "load" });
    await page.waitForTimeout(1500);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(500);
    expect(await readCls(page)).toBeLessThan(0.1);
    await ctx.close();
  });
});
