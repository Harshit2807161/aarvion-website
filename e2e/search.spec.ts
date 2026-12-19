import { expect, test } from "@playwright/test";
import { collectConsoleErrors } from "./helpers/console";

/**
 * The header search on real pages: Enter on a result lands on its `/product/<slug>` page.
 */
test.describe("header search at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("on a policy page, valsartan gives 3 options and Enter goes to the product page", async ({
    page,
  }) => {
    const errors = collectConsoleErrors(page);
    await page.goto("/legal/privacy");
    const q = page.locator("#q");
    await q.click();
    await expect(page.locator(".sugg-panel")).toBeVisible();
    await expect(page.getByText("Type a brand such as Sacuwin")).toBeVisible();
    await q.fill("valsartan");
    await expect(page.getByRole("option")).toHaveCount(3);
    await q.press("Enter");
    await expect(page).toHaveURL(/\/product\/sacuwin-50$/);
    expect(errors()).toEqual([]);
  });

  test("a one-letter typo still finds the brand, with no strength chips", async ({ page }) => {
    await page.goto("/legal/privacy");
    const q = page.locator("#q");
    await q.click();
    await expect(page.locator(".sugg-panel button")).toHaveCount(0);
    await q.fill("sacuwn");
    await expect(page.getByRole("option")).toHaveCount(3);
    await expect(page.getByRole("option").first()).toContainText("Sacuwin");
    // Never as if it were an exact match: the notice shows, and Enter alone opens nothing.
    const notice = "No exact match for “sacuwn”. Did you mean:";
    await expect(page.locator(".sugg-near")).toHaveText(notice);
    await expect(page.locator("#live")).toContainText(notice);
    await q.press("Enter");
    await expect(page.locator(".sugg-panel")).toBeVisible();
    await expect(page).toHaveURL(/\/legal\/privacy$/);
    await q.press("ArrowDown");
    await q.press("Enter");
    await expect(page).toHaveURL(/\/product\/sacuwin-50$/);
  });

  test("on the home page, mucohelp scrolls its pocket into view and focuses Add to cart", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.locator("#p-mucohelp")).toHaveCount(1);
    const q = page.locator("#q");
    await q.click();
    await q.fill("mucohelp");
    await expect(page.getByRole("option").first()).toBeVisible();
    await q.press("Enter");
    await expect(page.locator("#p-mucohelp")).toHaveClass(/is-found/);
    await expect(page.getByRole("button", { name: "Add to cart: Mucohelp" })).toBeFocused();
    await expect(page.locator("#p-mucohelp")).toBeInViewport();
  });

  test("Escape closes the list, then clears the field", async ({ page }) => {
    await page.goto("/legal/privacy");
    const q = page.locator("#q");
    await q.fill("sacu");
    await expect(page.getByRole("option").first()).toBeVisible();
    await q.press("Escape");
    await expect(page.locator(".sugg-panel")).toBeHidden();
    await expect(q).toHaveValue("sacu");
    await q.press("Escape");
    await expect(q).toHaveValue("");
  });

  test("the quick-actions card focuses the search", async ({ page }) => {
    await page.goto("/");
    await page.locator("[data-search]").first().click();
    await expect(page.locator("#q")).toBeFocused();
  });
});

test.describe("header search at 390", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the full-width search under the logo row works the same", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#p-mucohelp")).toHaveCount(1);
    const q = page.locator("#q");
    const box = await q.boundingBox();
    const logo = await page.locator(".brand").first().boundingBox();
    expect(box!.y).toBeGreaterThan(logo!.y + logo!.height - 1);
    await q.click();
    await q.fill("mucohelp");
    await expect(page.getByRole("option").first()).toBeVisible();
    await q.press("Enter");
    await expect(page.getByRole("button", { name: "Add to cart: Mucohelp" })).toBeFocused();
    await expect(page.locator("#p-mucohelp")).toBeInViewport();
  });
});

// #245-M2: the listbox is a lazy chunk; if it fails to load, the next focus, press or input in the
// search tries again, and the list then shows for what was typed.
test("the listbox chunk is fetched again after a failed load, and the list then shows", async ({
  page,
}) => {
  let failed = 0;
  let blocked = true;
  await page.route("**/_next/static/**/*.js", async (route) => {
    const res = await route.fetch();
    const body = await res.text();
    // The chunk that holds SuggestionList (its listbox label and option class).
    if (blocked && body.includes("sugg-opt") && body.includes('"Medicines"')) {
      failed++;
      return route.abort();
    }
    return route.fulfill({ response: res, body });
  });
  await page.goto("/legal/privacy");
  const q = page.locator("#q");
  await q.click(); // the first load, which fails
  await expect.poll(() => failed).toBeGreaterThan(0);
  await q.fill("valsart");
  await page.waitForTimeout(500);
  await expect(page.getByRole("option")).toHaveCount(0); // no list without the chunk
  await expect(q).toHaveAttribute("aria-expanded", "false");

  blocked = false; // the network is back
  await q.pressSequentially("an"); // typing retries the load
  await expect(page.getByRole("option")).toHaveCount(3);
  await expect(q).toHaveValue("valsartan");
  await expect(q).toHaveAttribute("aria-expanded", "true");
});
