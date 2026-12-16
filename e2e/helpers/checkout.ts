import { type Page, expect as baseExpect } from "@playwright/test";
import { rxHeaders, samplePng, signInByApi } from "./rx-api";

/**
 * Shared steps of the checkout, order and notification journeys (`checkout.spec.ts`,
 * `orders.spec.ts`, `notifications.spec.ts`). Everything is seeded through the app's own routes
 * (mock OTP sign-in, `POST /api/cart/items`) and every UI step waits on what the page shows or
 * answers, never on a fixed delay.
 */

/**
 * `expect` with a 15 s timeout for the order journeys: several steps wait on a page the server
 * renders per request (the fake gateway page, the order page), which is slow while CI or a laptop
 * is loaded. Every wait is still on page or network state, never a fixed delay.
 */
export const expect = baseExpect.configure({ timeout: 15_000 });

export const randomIp = () => `198.51.100.${1 + Math.floor(Math.random() * 254)}`;

export type Shopper = { email: string; ip: string; origin: string };

/**
 * A fresh signed-in shopper on `page`'s browser context: its own `x-real-ip` on every request (so
 * no rate limit is shared with another spec) and a session cookie from the mock OTP flow.
 */
export async function newShopper(page: Page, baseURL: string | undefined): Promise<Shopper> {
  const origin = new URL(baseURL!).origin;
  const ip = randomIp();
  await page.context().setExtraHTTPHeaders({ "x-real-ip": ip });
  const email = await signInByApi(page.request, origin, ip);
  return { email, ip, origin };
}

/** Puts `qty` packs of `slug` in the signed-in shopper's cart through the cart API. */
export async function seedCart(page: Page, shopper: Shopper, qty = 2, slug = "sacuwin-100") {
  const res = await page.request.post("/api/cart/items", {
    headers: rxHeaders(shopper.origin, shopper.ip),
    data: { slug, qty },
  });
  expect(res.status()).toBe(200);
}

/** The step's section on the checkout page, by its heading text. */
const stepHeading = (page: Page, name: string | RegExp) =>
  page.getByRole("heading", { name, level: 2 });

/** Step 1: add a new address (the book of a fresh shopper is empty, so the form is open). */
export async function addAddress(page: Page) {
  await expect(page.getByRole("heading", { name: "New address" })).toBeVisible();
  await page.getByLabel("Full name").fill("Asha Rao");
  await page.getByLabel("Mobile number").fill("9876543210");
  await page.getByLabel("Flat, house no., building").fill("12 Lake View Apartments");
  await page.getByLabel("Area, street, sector").fill("Karol Bagh");
  await page.getByLabel("Pincode").fill("110005");
  await page.getByLabel("City or town").fill("New Delhi");
  await page.getByLabel("State or union territory").selectOption("Delhi");
  await page.getByRole("button", { name: "Save and deliver here" }).click();
}

/** Step 2: upload a generated 1200 x 1600 PNG for "Asha Rao" through the real upload form. */
export async function uploadPrescription(page: Page) {
  await page
    .getByLabel("Choose a file", { exact: true })
    .setInputFiles({ name: "rx.png", mimeType: "image/png", buffer: await samplePng() });
  await page.getByLabel("Patient’s name").fill("Asha Rao");
  await page.getByRole("checkbox", { name: /^This is a valid prescription/ }).check();
  await page.getByRole("button", { name: "Send for review" }).click();
}

/** Steps 1 to 3 up to the Review step, paying by `method`. */
export async function reachReview(page: Page, method: "cod" | "online") {
  await page.goto("/checkout");
  await addAddress(page);
  await expect(stepHeading(page, "Prescription")).toBeVisible();
  await uploadPrescription(page);
  // The upload leaves the new prescription selected in the saved list; using it opens the payment step.
  await page.getByRole("button", { name: "Use this prescription" }).click();
  await expect(page.getByRole("group", { name: "How do you want to pay?" })).toBeVisible();
  await page
    .locator("label.opt", { hasText: method === "cod" ? "Cash on delivery" : "Pay online" })
    .click();
  await page.getByRole("button", { name: "Continue to review" }).click();
  await expect(page.getByRole("button", { name: "Place order" })).toBeVisible();
}

/** Places the order and waits for the order page; returns the order number. */
export async function placeOrder(page: Page): Promise<string> {
  await page.getByRole("button", { name: "Place order" }).click();
  await page.waitForURL(/\/order\/AAR-\d{4}-\d{5,}$/);
  return /AAR-\d{4}-\d{5,}/.exec(page.url())![0];
}

export type ApiOrder = { number: string; status: string };

/** `GET /api/orders` through the page context (it shares the browser context's session cookie). */
export async function listOrders(page: Page): Promise<ApiOrder[]> {
  const res = await page.request.get("/api/orders");
  expect(res.status()).toBe(200);
  return ((await res.json()) as { orders: ApiOrder[] }).orders;
}

/** A fresh shopper's cart of two Sacuwin 100 → a placed cash-on-delivery order; returns its number. */
export async function placeCodOrder(page: Page, shopper: Shopper): Promise<string> {
  await seedCart(page, shopper, 2);
  await reachReview(page, "cod");
  return placeOrder(page);
}

/**
 * Presses Pay or Fail on `/dev/pay/[id]`. That page is server-rendered, so its buttons are in the
 * HTML before React attaches their handlers and an early click is lost; wait until React has
 * attached them (it puts a `__reactProps$…` key on the element), then click.
 */
export async function pressOnFakeGateway(page: Page, name: "Pay" | "Fail") {
  const button = page.getByRole("button", { name, exact: true });
  await expect(page.getByRole("heading", { name: "Test payment" })).toBeVisible();
  await expect
    .poll(() => button.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps"))))
    .toBe(true);
  await button.click();
}
