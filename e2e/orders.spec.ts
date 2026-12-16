import { test } from "@playwright/test";
import { collectConsoleErrors } from "./helpers/console";
import {
  expect,
  newShopper,
  placeCodOrder,
  pressOnFakeGateway,
  reachReview,
  seedCart,
} from "./helpers/checkout";

/**
 * The order page and list end to end: cancelling with a reason, Re-order into the cart, another
 * account's order URL, and the money wording of a prepaid order that was never confirmed paid.
 * Each run signs a fresh address in with its own `x-real-ip` (see `helpers/checkout.ts`).
 */

test.describe.configure({ timeout: 90_000 });

test("cancel a placed order with a reason; the page and the list say Cancelled", async ({
  page,
  baseURL,
}) => {
  const errors = collectConsoleErrors(page);
  const shopper = await newShopper(page, baseURL);
  const number = await placeCodOrder(page, shopper);

  await page.getByRole("button", { name: "Cancel order" }).click();
  const dialog = page.getByRole("dialog", { name: "Cancel this order?" });
  await dialog.locator("label.opt", { hasText: "I ordered by mistake" }).click();
  await dialog.getByRole("button", { name: "Cancel order" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Order cancelled", level: 1 })).toBeVisible();
  await expect(page.getByText("Cancelled", { exact: true }).first()).toBeVisible();
  // Cash on delivery: nothing was taken, so the page may say so.
  await expect(page.getByText("Nothing was charged.")).toBeVisible();

  await page.goto("/account/orders");
  const row = page.locator(`a[href="/order/${number}"]`);
  await expect(row).toBeVisible();
  await expect(row).toContainText("Cancelled");
  expect(errors()).toEqual([]);
});

test("Re-order puts the same lines in the cart", async ({ page, baseURL }) => {
  const errors = collectConsoleErrors(page);
  const shopper = await newShopper(page, baseURL);
  await placeCodOrder(page, shopper);

  await page.getByRole("button", { name: "Re-order" }).click();
  await expect(page.getByText("Added to your cart.").first()).toBeVisible();
  await page.goto("/cart");
  await expect(page.getByRole("heading", { name: /Sacuwin 100/ })).toBeVisible();
  await expect(page.locator(".sh-cart")).toHaveAttribute("aria-label", "Cart, 2 packs");
  expect(errors()).toEqual([]);
});

test("another account opening the order URL sees that it was not found", async ({
  page,
  browser,
  baseURL,
}) => {
  const shopper = await newShopper(page, baseURL);
  const number = await placeCodOrder(page, shopper);

  const other = await browser.newContext({ baseURL });
  try {
    const otherPage = await other.newPage();
    // Chrome logs the page's own failed fetch of the order API (the 404 below); that one URL is
    // allowed and nothing else.
    const errors = collectConsoleErrors(
      otherPage,
      (text, url) =>
        text.includes("status of 404") && new URL(url).pathname === `/api/orders/${number}`,
    );
    await newShopper(otherPage, baseURL);
    await otherPage.goto(`/order/${number}`);
    await expect(otherPage.getByText("We couldn’t find this order.")).toBeVisible();
    await expect(otherPage.getByText(number)).toHaveCount(0);
    // The server side: the order API answers the same 404 as for an order that does not exist.
    expect((await otherPage.request.get(`/api/orders/${number}`)).status()).toBe(404);
    expect(errors()).toEqual([]);
  } finally {
    await other.close();
  }
});

test("a prepaid order cancelled before payment never says nothing was charged", async ({
  page,
  baseURL,
}) => {
  const errors = collectConsoleErrors(page);
  const shopper = await newShopper(page, baseURL);
  await seedCart(page, shopper, 2);
  await reachReview(page, "online");
  await page.getByRole("button", { name: "Place order" }).click();
  await pressOnFakeGateway(page, "Fail");
  await page.waitForURL(/\/order\/AAR-\d{4}-\d{5,}$/);
  await expect(page.getByRole("button", { name: "Pay now" })).toBeVisible();

  await page.getByRole("button", { name: "Cancel order" }).click();
  const dialog = page.getByRole("dialog", { name: "Cancel this order?" });
  // The dialog says the same as the page will: a payment may already have been taken.
  await expect(dialog).toContainText("If a payment has already been taken");
  await expect(dialog).not.toContainText("Nothing has been charged");
  await dialog.locator("label.opt", { hasText: "I ordered by mistake" }).click();
  await dialog.getByRole("button", { name: "Cancel order" }).click();
  await expect(page.getByRole("heading", { name: "Order cancelled", level: 1 })).toBeVisible();

  const main = page.locator("main");
  await expect(main).toContainText("If a payment has already been taken");
  await expect(main).toContainText("Payment not confirmed");
  await expect(main).not.toContainText("Nothing was charged");
  await expect(main).not.toContainText("to pay online");
  expect(errors()).toEqual([]);
});
