import { expect, test } from "@playwright/test";
import { collectConsoleErrors } from "./helpers/console";
import {
  listOrders,
  newShopper,
  placeOrder,
  pressOnFakeGateway,
  reachReview,
  seedCart,
} from "./helpers/checkout";

/**
 * Checkout end to end against the built server (mock OTP, memory file store, the fake payment
 * gateway behind `ONLINE_PAYMENTS_PREVIEW=1`): cash on delivery, a double click, and both prepaid
 * outcomes. Each run signs a fresh address in through the API with its own `x-real-ip`, so no
 * rate limit or cart is shared with another spec, and seeds the cart through `POST /api/cart/items`.
 */

test("cash on delivery: address, prescription, payment, review, place", async ({
  page,
  baseURL,
}) => {
  const errors = collectConsoleErrors(page);
  const shopper = await newShopper(page, baseURL);
  await seedCart(page, shopper, 2);
  await reachReview(page, "cod");
  await expect(page.getByText("₹774").first()).toBeVisible();

  await placeOrder(page);
  await expect(
    page.getByRole("heading", { name: "We’re checking your prescription", level: 1 }),
  ).toBeVisible();
  await expect(page.locator(".sh-cart")).toHaveAttribute("aria-label", "Cart, empty");
  expect(errors()).toEqual([]);
});

test("a double click on Place order places one order", async ({ page, baseURL }) => {
  const errors = collectConsoleErrors(page);
  const shopper = await newShopper(page, baseURL);
  await seedCart(page, shopper, 2);
  await reachReview(page, "cod");

  await page.getByRole("button", { name: "Place order" }).dblclick();
  await page.waitForURL(/\/order\/AAR-\d{4}-\d{5,}$/);
  const [only, ...rest] = await listOrders(page);
  expect(rest).toEqual([]);
  expect(page.url()).toContain(only!.number);
  expect(errors()).toEqual([]);
});

test("prepaid: Pay on the fake gateway page places the order as paid online", async ({
  page,
  baseURL,
}) => {
  const errors = collectConsoleErrors(page);
  const shopper = await newShopper(page, baseURL);
  await seedCart(page, shopper, 2);
  await reachReview(page, "online");

  await page.getByRole("button", { name: "Place order" }).click();
  await expect(page.getByRole("heading", { name: "Test payment" })).toBeVisible();
  await expect(page.getByText("₹774")).toBeVisible();
  await pressOnFakeGateway(page, "Pay");

  await page.waitForURL(/\/order\/AAR-\d{4}-\d{5,}$/);
  await expect(page.getByText("Paid online", { exact: true }).first()).toBeVisible();
  const [order] = await listOrders(page);
  expect(order).toMatchObject({ status: "placed" });
  expect(page.url()).toContain(order!.number);
  expect(errors()).toEqual([]);
});

test("prepaid: a failed payment leaves an unpaid order that Pay now completes", async ({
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
  await expect(
    page.getByRole("heading", { name: "Waiting for your payment", level: 1 }),
  ).toBeVisible();
  const payNow = page.getByRole("button", { name: "Pay now" });
  await expect(payNow).toBeVisible();
  // Money wording: an order that is not confirmed paid never claims nothing was charged.
  await expect(page.locator("main")).not.toContainText("Nothing was charged");
  expect((await listOrders(page))[0]).toMatchObject({ status: "pending_payment" });

  await payNow.click();
  await pressOnFakeGateway(page, "Pay");
  await page.waitForURL(/\/order\/AAR-\d{4}-\d{5,}$/);
  await expect(page.getByText("Paid online", { exact: true }).first()).toBeVisible();
  expect((await listOrders(page))[0]).toMatchObject({ status: "placed" });
  expect(errors()).toEqual([]);
});
