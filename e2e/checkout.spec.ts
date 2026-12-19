import { test } from "@playwright/test";
import { classify } from "../src/config/security-headers";
import { collectConsoleErrors } from "./helpers/console";
import { expectHeaderSet } from "./helpers/headers";
import {
  expect,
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

test.describe.configure({ timeout: 90_000 });

test("cash on delivery: address, prescription, payment, review, place", async ({
  page,
  baseURL,
}) => {
  const errors = collectConsoleErrors(page);
  const shopper = await newShopper(page, baseURL);
  await seedCart(page, shopper, 2);
  await reachReview(page, "cod");
  // The Review step's own total, not the order summary rail that shows it on every step.
  const review = page.locator("section", { has: page.locator("#s4-h") });
  await expect(review.locator(".place-total")).toContainText("₹1,708");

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
  // The footer offers what checkout offers (V2 m11): this server has online payments on.
  await expect(page.locator(".foot-pay")).toContainText("UPI");

  await page.getByRole("button", { name: "Place order" }).click();
  await expect(page.getByRole("heading", { name: "Test payment" })).toBeVisible();
  await expect(page.getByText("₹1,537")).toBeVisible();
  // H2's carry: the fake gateway page, a document of the store class, carries its headers once.
  expect(classify(new URL(page.url()).pathname)).toBe("store");
  const gatewayPage = await page.request.get(page.url(), { maxRedirects: 0 });
  expect(gatewayPage.status()).toBe(200);
  expectHeaderSet(gatewayPage, "store");
  await pressOnFakeGateway(page, "Pay");

  await page.waitForURL(/\/order\/AAR-\d{4}-\d{5,}$/);
  await expect(page.getByText("Paid online", { exact: true }).first()).toBeVisible();
  const receipt = page.locator(".ord-aside .receipt");
  await expect(receipt.locator("[data-prepaid]")).toContainText("₹171");
  await expect(receipt.locator(".sum-total")).toContainText("₹1,537");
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
  // The failure is named, from what the server has: no payment recorded yet (V2 m2). A late UPI
  // capture is still possible, so the page says where such money goes, never that none was taken.
  await expect(
    page.getByRole("heading", { name: "Your payment didn’t go through", level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByText(/^If money left your account, it will be applied to this order or refunded\./),
  ).toBeVisible();
  const payNow = page.getByRole("button", { name: "Pay now" });
  await expect(payNow).toBeVisible();
  // (The money wording of a cancelled prepaid order is pinned in orders.spec.ts.)
  expect((await listOrders(page))[0]).toMatchObject({ status: "pending_payment" });

  await payNow.click();
  await pressOnFakeGateway(page, "Pay");
  await page.waitForURL(/\/order\/AAR-\d{4}-\d{5,}$/);
  await expect(page.getByText("Paid online", { exact: true }).first()).toBeVisible();
  expect((await listOrders(page))[0]).toMatchObject({ status: "placed" });
  expect(errors()).toEqual([]);
});
