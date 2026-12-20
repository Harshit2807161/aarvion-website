import AxeBuilder from "@axe-core/playwright";
import { type APIRequestContext, type Page, expect, test } from "@playwright/test";
import { CART_GUEST_STORAGE_KEY } from "../src/lib/cart/cart";
import { START_PAGES } from "./helpers/pages";

/**
 * Accessibility and small-screen checks on every start page (section 9: WCAG 2.2 AA, 360 px
 * through large desktop). axe runs with the WCAG A and AA tag sets and must find nothing; there
 * is no rule exclusion, so a violation is fixed in the page, never silenced here. The report
 * lists rule id, impact and the CSS target, never the page text.
 */
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const VIEWPORTS = [
  { width: 360, height: 740 },
  { width: 1440, height: 900 },
];

async function axeViolations(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  return violations.map(
    (v) => `${v.id} (${v.impact ?? "n/a"}): ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`,
  );
}

for (const viewport of VIEWPORTS) {
  test.describe(`${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    for (const path of START_PAGES) {
      test(`axe finds nothing on ${path}`, async ({ page }) => {
        await page.goto(path);
        await page.waitForLoadState("load");
        expect(await axeViolations(page)).toEqual([]);
      });
    }
  });
}

test.describe("360 px", () => {
  test.use({ viewport: { width: 360, height: 740 } });

  for (const path of START_PAGES) {
    test(`${path} does not scroll sideways`, async ({ page }) => {
      await page.goto(path);
      await page.waitForLoadState("load");
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(width).toBeLessThanOrEqual(360);
    });
  }
});

test("the category bar fits between its phone and desktop layouts", async ({ page }) => {
  await page.goto("/legal/terms");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  for (const width of [768, 880, 881, 900, 960, 1024, 1060, 1061, 1100, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const over = await page.evaluate(() => {
      const s = document.scrollingElement!;
      return s.scrollWidth - s.clientWidth;
    });
    expect(over, `at ${width}px`).toBeLessThanOrEqual(0);
  }
});

for (const viewport of VIEWPORTS) {
  test.describe(`overlays at ${viewport.width}`, () => {
    test.use({ viewport });

    test("the open sign-in dialog passes axe", async ({ page }) => {
      // The pill asks for the session once hydrated; click only after that, or the plain link
      // would navigate to /login.
      const asked = page.waitForResponse((r) => r.url().endsWith("/api/auth/session"));
      await page.goto("/");
      await asked;
      await page.locator("[data-account-pill]").click();
      await expect(page.getByRole("dialog", { name: "Sign in" })).toBeVisible();
      expect(await axeViolations(page)).toEqual([]);
    });

    test("the open cart drawer passes axe", async ({ page }) => {
      await page.addInitScript(
        ([key, lines]) => sessionStorage.setItem(key as string, JSON.stringify(lines)),
        [CART_GUEST_STORAGE_KEY, { lines: [{ slug: "sacuwin-100", qty: 1 }] }],
      );
      await page.goto("/product/sacuwin-100");
      const pill = page.locator(".sh-cart");
      await expect(pill).toHaveAttribute("aria-label", "Cart, 1 pack");
      await pill.click();
      const drawer = page.getByRole("dialog", { name: /^Your cart/ });
      await expect(drawer).toBeVisible();
      await expect(drawer.locator(".sum-total")).toBeVisible();
      expect(await axeViolations(page)).toEqual([]);
    });
  });
}

async function lastCode(request: APIRequestContext, email: string): Promise<string> {
  let code: string | undefined;
  await expect
    .poll(async () => {
      const res = await request.get(`/dev/outbox?to=${encodeURIComponent(email)}`);
      const { messages } = (await res.json()) as { messages: { payload: { text: string } }[] };
      code = messages.length ? /\d{6}/.exec(messages.at(-1)!.payload.text)?.[0] : undefined;
      return code;
    })
    .toMatch(/^\d{6}$/);
  return code!;
}

test("the /login code field is a one-time-code input and accepts a pasted code", async ({
  page,
  request,
  context,
}) => {
  test.setTimeout(60_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const email = `e2e-a11y-${Date.now()}@example.test`;
  await page.setExtraHTTPHeaders({
    "x-real-ip": `198.51.100.${1 + Math.floor(Math.random() * 254)}`,
  });
  await page.goto("/login");
  await page.locator('label[for="pg-via-email"]').click();
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page.getByRole("heading", { name: "Enter the code" })).toBeVisible();

  const field = page.getByLabel("6-digit code");
  await expect(field).toHaveAttribute("autocomplete", "one-time-code");
  await expect(field).toHaveAttribute("inputmode", "numeric");

  // Paste the real code, with the spacing a mail client or SMS preview adds: the field must take
  // it (a field that blocks paste fails the section 9 rule). A new address then reaches the profile step.
  const code = await lastCode(request, email);
  await page.evaluate(
    (text) => navigator.clipboard.writeText(text),
    `${code.slice(0, 3)} ${code.slice(3)}`,
  );
  await field.focus();
  await page.keyboard.press("ControlOrMeta+V");
  await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
});
