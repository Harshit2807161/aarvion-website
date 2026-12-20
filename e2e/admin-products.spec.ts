import { expect, test, type Locator, type Page } from "@playwright/test";
import { MongoClient } from "mongodb";
import { collectConsoleErrors } from "./helpers/console";
import { signInByApi } from "./helpers/rx-api";
import { e2eDbName } from "./helpers/db";

/**
 * The staff products page in a real browser (Task D20): it hydrates under the admin CSP, the
 * native dialogs behave (Escape, focus), and the real route answers a refused edit with words.
 * The component tests cover the rest with a stubbed API. Nothing here saves a product: the e2e
 * database is shared with the storefront specs, which read the same catalogue.
 */
const URI =
  process.env.MONGODB_URI ?? "mongodb://localhost:27017/?replicaSet=rs0&directConnection=true";
const DB = e2eDbName();

/** An admin user document, signed in by the mock OTP like a returning customer. */
async function signInAdmin(page: Page, baseURL: string) {
  const origin = new URL(baseURL).origin;
  const email = `e2e-admin-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
  const client = new MongoClient(URI, { serverSelectionTimeoutMS: 5_000 });
  try {
    const now = new Date();
    await client
      .db(DB)
      .collection("users")
      .insertOne({
        email,
        emailVerifiedAt: now,
        name: "E2E Admin",
        role: "admin",
        staff: { displayName: "E2E Admin" },
        createdAt: now,
        updatedAt: now,
        lastLoginAt: now,
      });
  } finally {
    await client.close();
  }
  const ip = `198.51.100.${1 + Math.floor(Math.random() * 254)}`;
  await signInByApi(page.request, origin, ip, email);
}

/** The dialog's middle is the page area's middle (the reset's `margin: 0` put it in the corner). */
async function expectCentred(page: Page, dialog: Locator) {
  // The body's width, not the viewport's: base.css reserves a scrollbar gutter, which Linux leaves
  // empty beside the page and `clientWidth` does not subtract when no scrollbar is drawn.
  const { width, height } = await page.evaluate(() => ({
    width: document.body.getBoundingClientRect().width,
    height: innerHeight,
  }));
  await expect
    .poll(async () => {
      const b = (await dialog.boundingBox())!;
      return Math.max(
        Math.abs(b.x + b.width / 2 - width / 2),
        Math.abs(b.y + b.height / 2 - height / 2),
      );
    })
    .toBeLessThanOrEqual(1);
}

test("the products page: filters, the hide question, the edit panel, Escape and a refused edit", async ({
  page,
  baseURL,
  browserName,
}) => {
  // WebKit refuses the Secure `__Host-` session cookie on http://localhost (see admin-viewer).
  test.skip(browserName === "webkit", "no staff session on WebKit over http");
  await signInAdmin(page, baseURL!);
  const errors = collectConsoleErrors(page);
  await page.goto("/admin/products");
  await expect(page.getByRole("heading", { level: 1, name: "Products" })).toBeVisible();
  const rows = page.getByRole("row");
  await expect(rows.nth(1)).toBeVisible(); // the header, then the loaded products
  // Product rows are the focusable ones; the "No products match" row is not a product.
  const products = page.locator("tbody tr[tabindex]");
  const total = await products.count();
  // The photo has its full size: the table's narrow first column once shrank it to nothing.
  const photo = (await products.first().locator("img.thumb").boundingBox())!;
  expect([photo.width, photo.height]).toEqual([36, 36]);

  // "Needs photo swap" narrows the list and says how many.
  const swap = page.getByRole("button", { name: /Needs photo swap/ });
  const count = Number((await swap.textContent())!.replace(/\D/g, ""));
  await swap.click();
  await expect(products).toHaveCount(count);
  await expect(page).toHaveURL(/[?&]swap=1/);
  await swap.click();
  await expect(products).toHaveCount(total);

  // The rest uses one stable, active product (the catalogue's contents change; its slug stays),
  // and never changes it: the e2e database is shared with the storefront specs.
  const target = rows.filter({ hasText: "Sacuwin 100" }).first();
  await expect(target.getByRole("switch")).toHaveAttribute("aria-checked", "true");

  // The hide question is a native dialog: Escape answers no and focus returns to the switch.
  const sw = target.getByRole("switch");
  const name = (await sw.getAttribute("aria-label"))!.replace(/ active$/, "");
  await sw.focus();
  await sw.click();
  const ask = page.getByRole("dialog", { name: `Hide ${name} from the store?` });
  await expect(ask).toBeVisible();
  await expectCentred(page, ask);
  await page.keyboard.press("Escape");
  await expect(ask).toBeHidden();
  await expect(sw).toBeFocused();
  await expect(sw).toHaveAttribute("aria-checked", "true");

  // The edit panel is a real modal: the real route refuses a claim and names the field.
  await target.getByText("Sacuwin 100").first().click();
  const panel = page.getByRole("dialog").first();
  await expect(panel).toBeVisible();
  // An MRP change over 25% asks first, naming both prices; Go back sends nothing.
  const mrp = panel.getByLabel("MRP (₹ per strip or bottle)");
  const original = await mrp.inputValue();
  await mrp.fill("99999");
  await panel.getByRole("button", { name: "Save changes" }).click();
  const confirm = page.getByRole("dialog", {
    name: /^Change MRP from .* That is more than 25%\.$/,
  });
  await expect(confirm).toBeVisible();
  await expectCentred(page, confirm);
  await confirm.getByRole("button", { name: "Go back" }).click();
  await expect(confirm).toBeHidden();
  await mrp.fill(original);

  await panel.getByLabel("Name").fill("Sugar cure tablets");
  await panel.getByRole("button", { name: "Save changes" }).click();
  await expect(panel.getByRole("alert")).toContainText("The name makes a claim");
  await expect(panel.getByLabel("Name")).toHaveAttribute("aria-invalid", "true");

  // Escape asks before dropping edits and answers only the topmost dialog; focus returns to the row.
  await page.keyboard.press("Escape");
  const discard = page.getByRole("dialog", { name: "Discard your changes?" });
  await expect(discard).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(discard).toBeHidden();
  await expect(panel).toBeVisible();
  // A third Escape must ask again, not close the panel under its own state (close-watcher rules).
  await page.keyboard.press("Escape");
  await expect(discard).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(discard).toBeHidden();
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "Cancel" }).click();
  await page
    .getByRole("dialog", { name: "Discard your changes?" })
    .getByRole("button", { name: "Discard changes" })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(target).toBeFocused();

  expect(errors().filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
});

// A 1x1 PNG: the real upload route re-encodes it and stores the file, which nothing references.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

test("the photo editor uploads through the real route and saves nothing", async ({
  page,
  baseURL,
  browserName,
}) => {
  test.skip(browserName === "webkit", "no staff session on WebKit over http");
  await signInAdmin(page, baseURL!);
  const errors = collectConsoleErrors(page);
  await page.goto("/admin/products");
  const target = page.getByRole("row").filter({ hasText: "Sacuwin 100" }).first();
  await target.getByRole("button", { name: /^Change photos of/ }).click();
  const panel = page.getByRole("dialog", { name: /^Photos of/ });
  await panel
    .getByLabel("Add photos")
    .setInputFiles({ name: "front.png", mimeType: "image/png", buffer: PNG });
  await expect(panel.getByRole("button", { name: "Save photos" })).toBeEnabled();
  await expect(panel.getByRole("img", { name: "Photo 1" })).toBeVisible();
  // Closing asks, and nothing was saved.
  await panel.getByRole("button", { name: "Cancel" }).click();
  await page
    .getByRole("dialog", { name: "Discard your changes?" })
    .getByRole("button", { name: "Discard changes" })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(errors().filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
});

test("Add product: the real route refuses a claim, then creates an inactive product with its photo", async ({
  page,
  baseURL,
  browserName,
}) => {
  test.skip(browserName === "webkit", "no staff session on WebKit over http");
  await signInAdmin(page, baseURL!);
  const errors = collectConsoleErrors(page);
  await page.goto("/admin/products?status=on"); // a filter that would hide the new, inactive row
  await page.getByRole("button", { name: "Add product" }).click();
  const panel = page.getByRole("dialog", { name: "Add product" });
  const stamp = Date.now().toString(36);
  await panel.getByLabel("Name").fill(`E2e Added ${stamp}`);
  await expect(panel.getByLabel("Slug", { exact: true })).toHaveValue(`e2e-added-${stamp}`);
  await panel.getByLabel("Therapy area").selectOption({ index: 1 });
  await panel.getByLabel("Ingredient 1", { exact: true }).fill("Metformin");
  await panel.getByLabel("Strength 1", { exact: true }).fill("500 mg");
  await panel.getByLabel("Dosage form").fill("Tablet");
  await panel.getByLabel("Pack", { exact: true }).fill("Strip of 10 tablets");
  await panel.getByLabel("MRP (₹ per strip or bottle)").fill("404");
  await panel.getByLabel("Marketer").fill("Best price Pharma");
  await panel
    .getByLabel("Add photos")
    .setInputFiles({ name: "front.png", mimeType: "image/png", buffer: PNG });
  await expect(panel.getByText("front.png")).toBeVisible();
  await panel.getByRole("button", { name: "Add product" }).click();
  await expect(panel.getByRole("alert")).toContainText("The marketer makes a claim");
  await panel.getByLabel("Marketer").fill("Aarvion Pharmaceuticals");
  await panel.getByRole("button", { name: "Add product" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const row = page.getByRole("row").filter({ hasText: `E2e Added ${stamp}` });
  await expect(row).toBeVisible();
  await expect(row.getByRole("switch")).toHaveAttribute("aria-checked", "false");
  expect(errors().filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
});

test("Add product on the placeholder pack needs no photo and shows the default MRP", async ({
  page,
  baseURL,
  browserName,
}) => {
  test.skip(browserName === "webkit", "no staff session on WebKit over http");
  await signInAdmin(page, baseURL!);
  await page.goto("/admin/products");
  await page.getByRole("button", { name: "Add product" }).click();
  const panel = page.getByRole("dialog", { name: "Add product" });
  const stamp = Date.now().toString(36);
  await panel.getByLabel("Name", { exact: true }).fill(`E2e Bare ${stamp}`);
  await panel.getByLabel("Therapy area").selectOption({ index: 1 });
  await panel.getByLabel("Ingredient 1", { exact: true }).fill("Metformin");
  await panel.getByLabel("Strength 1", { exact: true }).fill("500 mg");
  await panel.getByLabel("Dosage form").fill("Tablet");
  await panel.getByLabel("Pack", { exact: true }).fill("Strip of 10 tablets");
  await panel.getByLabel("Marketer").fill("Aarvion Pharmaceuticals");
  await panel.getByLabel("Printed MRP not available — use the default (₹404)").check();
  await panel.getByLabel("Photos show").selectOption("placeholder");
  await panel.getByRole("button", { name: "Add product" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const row = page.getByRole("row").filter({ hasText: `E2e Bare ${stamp}` });
  await expect(row).toContainText("₹404 (default)");
  await expect(row).toContainText("Needs swap");
  // The shared pack is a committed static file of its own: the thumbnail really loads.
  const thumb = row.locator("img.thumb");
  await expect(thumb).toHaveAttribute(
    "src",
    /^\/catalogue\/placeholder\/(cutout-)?[0-9a-f]{8}\.webp$/,
  );
  await expect
    .poll(() => thumb.evaluate((i: HTMLImageElement) => i.naturalWidth))
    .toBeGreaterThan(0);
});

test("a signed-out visitor to /admin/products gets the sign-in panel, not the table", async ({
  page,
}) => {
  await page.goto("/admin/products");
  await expect(page.getByRole("heading", { name: "Sign in to the staff admin" })).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
});
