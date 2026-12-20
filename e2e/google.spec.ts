import { expect, test, type Page } from "@playwright/test";

/**
 * Sign in with Google against the fake provider (`GOOGLE_SIGN_IN_FAKE=1`, `/dev/google`): a new
 * customer signs up through the usual step, a returning one comes straight back, and both keep the
 * guest cart.
 */
const pill = (page: Page) => page.locator(".sh-cart");
const ADD = { name: "Add to cart: Sacuwin 100" };

test.beforeEach(async ({ page }) => {
  // The callback spends the email code's per-IP budget: one address per test.
  await page.setExtraHTTPHeaders({
    "x-real-ip": `198.51.100.${1 + Math.floor(Math.random() * 254)}`,
  });
});

/** Adds a pack as a guest, so the cart has something to merge. */
async function guestCart(page: Page) {
  await page.goto("/category/cardiology");
  await page.getByRole("button", ADD).click();
  await expect(pill(page)).toHaveAttribute("aria-label", "Cart, 1 pack");
}

/** Google's stand-in: pick the account and come back as Google would. */
async function atGoogle(page: Page, email: string) {
  await expect(page).toHaveURL(/\/dev\/google\?/);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Name", { exact: true }).fill("Asha Google");
  await page.getByRole("button", { name: "Continue" }).click();
}

test("a new customer signs up with Google and keeps the guest cart", async ({ page }) => {
  const email = `e2e-g-new-${Date.now()}@gmail.com`;
  await guestCart(page);
  await page.goto("/login?next=/cart");
  await page.getByRole("link", { name: "Continue with Google" }).click();
  await atGoogle(page, email);

  await expect(page).toHaveURL(/\/login\?google=continue&next=%2Fcart$/);
  await expect(page.getByRole("heading", { name: "Create your account" })).toBeVisible();
  await expect(page.getByText(email)).toBeVisible();
  await expect(page.getByLabel("Full name")).toHaveValue("Asha Google");
  await page.getByRole("checkbox", { name: "I am 18 or older" }).check();
  await page.getByRole("checkbox", { name: /Terms of use/ }).check();
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page).toHaveURL(/\/cart$/);
  await expect(pill(page)).toHaveAttribute("aria-label", "Cart, 1 pack");
  await page.goto("/account");
  const google = page.locator('[data-channel="google"]');
  await expect(google).toContainText("Connected");
  await expect(google.getByRole("button", { name: "Disconnect" })).toBeVisible();
});

test("a returning customer comes straight back from the header dialog", async ({ browser }) => {
  const email = `e2e-g-back-${Date.now()}@gmail.com`;
  // First visit: the account is made, then this browser goes away.
  const first = await browser.newPage();
  await first.goto("/login");
  await first.getByRole("link", { name: "Continue with Google" }).click();
  await atGoogle(first, email);
  await first.getByRole("checkbox", { name: "I am 18 or older" }).check();
  await first.getByRole("checkbox", { name: /Terms of use/ }).check();
  await first.getByRole("button", { name: "Create account" }).click();
  await expect(first).toHaveURL(/\/$/);
  await first.context().close();

  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.setExtraHTTPHeaders({ "x-real-ip": "198.51.100.250" });
  await guestCart(page);
  const asked = page.waitForResponse((r) => r.url().endsWith("/api/auth/session"));
  await page.reload();
  await asked;
  await page.locator("[data-account-pill]").click();
  const dialog = page.getByRole("dialog", { name: "Sign in" });
  await dialog.getByRole("link", { name: "Continue with Google" }).click();
  await atGoogle(page, email);

  // Back where the dialog was opened, signed in, with the guest pack merged.
  await expect(page).toHaveURL(/\/category\/cardiology$/);
  await expect(page.locator("[data-account-pill]")).toHaveAttribute("aria-label", "Your account");
  await expect(pill(page)).toHaveAttribute("aria-label", "Cart, 1 pack");
  await ctx.close();
});
