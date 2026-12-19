import { test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { collectConsoleErrors } from "./helpers/console";
import {
  expect,
  newShopper,
  placeCodOrder,
  randomIp,
  pressOnFakeGateway,
  reachReview,
  seedCart,
} from "./helpers/checkout";
import { watchCspViolations } from "./helpers/csp";
import { saleUnit } from "../src/server/catalogue/pricing";
import { insertStaff, signInThroughLogin, staffSession } from "./helpers/staff";

/**
 * The pharmacist, operations and admin paths through the real admin pages (Task D22), each from a
 * fresh customer on its own `x-real-ip` and with fresh staff, so a run can repeat on the same
 * database: a COD order from its Rx approval to delivery; a prepaid order whose Rx an admin rejects,
 * which cancels and refunds it; an MRP edit (restored afterwards, the catalogue is
 * shared with the storefront specs); the role fence between operations and the Rx queue; and the
 * noindex pair on `/admin`. Every page is watched for console errors and CSP violations.
 * Staff sessions need the Secure `__Host-` cookie, which WebKit refuses on http://localhost, so
 * these specs run on Chromium only (the other projects match `admin-viewer.spec.ts` alone).
 */

/** A customer's own Rx id: the newest of `GET /api/prescriptions` (the page's session). */
async function rxIdOf(page: Page): Promise<string> {
  const res = await page.request.get("/api/prescriptions");
  expect(res.status()).toBe(200);
  return ((await res.json()) as { items: { id: string }[] }).items[0]!.id;
}

/** Yesterday on the India calendar, as the date field's value: a prescription that is valid today. */
const yesterdayIst = () =>
  new Date(Date.now() + 330 * 60_000 - 86_400_000).toISOString().slice(0, 10);

/** The pharmacist's review page of `rxId`: the queue first (it loads and lists), then the file. */
async function openReview(pharmacist: Page, rxId: string) {
  await pharmacist.goto("/admin/prescriptions");
  await expect(pharmacist.getByRole("heading", { level: 1, name: "Prescriptions" })).toBeVisible();
  await expect(pharmacist.getByRole("link", { name: /^Open / }).first()).toBeVisible();
  // The shared database keeps other runs' pending prescriptions, so this run's is opened by id.
  await pharmacist.goto(`/admin/prescriptions/${rxId}`);
  await expect(pharmacist.getByRole("img", { name: "Prescription file" })).toBeVisible();
  await expect
    .poll(() =>
      pharmacist
        .getByRole("img", { name: "Prescription file" })
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBeGreaterThan(0);
}

test("a COD order: the pharmacist approves its Rx, operations pack, ship and deliver it", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const errors = collectConsoleErrors(page);
  const violations = await watchCspViolations(page);
  const shopper = await newShopper(page, baseURL);
  const number = await placeCodOrder(page, shopper);
  const rxId = await rxIdOf(page);

  // The pharmacist signs in the way staff do: /login?next=/admin, then the code.
  const pharma = await browser.newContext({
    baseURL,
    extraHTTPHeaders: { "x-real-ip": randomIp() },
  });
  const ops = await staffSession(browser, baseURL, "operations");
  try {
    const rx = await pharma.newPage();
    const rxErrors = collectConsoleErrors(rx);
    const rxViolations = await watchCspViolations(rx);
    await signInThroughLogin(rx, rx.request, await insertStaff("pharmacist"));
    await expect(rx.getByRole("navigation", { name: "Primary" })).toContainText("Prescriptions");

    await openReview(rx, rxId);
    // Approving without the attestation is refused in the page, and nothing is sent.
    await rx.getByLabel("Doctor's name", { exact: true }).fill("Dr. Meera Iyer");
    await rx.getByLabel("Doctor's registration no.", { exact: true }).fill("MH-45821");
    await rx.getByLabel("Prescription date").fill(yesterdayIst());
    await rx.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(rx.getByText("Tick the box to confirm you checked").first()).toBeVisible();
    await rx.getByRole("checkbox", { name: /^I checked that this prescription covers/ }).check();
    await rx.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(rx.getByRole("heading", { name: "What happened to the orders" })).toBeVisible();
    await expect(rx.getByText(`Confirmed ${number}`)).toBeVisible();

    // Operations take the confirmed order to delivered, cash collected.
    await ops.page.goto(`/admin/orders/${number}`);
    await ops.page.getByRole("button", { name: "Mark packed" }).click();
    await expect(ops.page.getByText("Order marked as packed.")).toBeVisible();
    await ops.page.getByRole("button", { name: "Ship order" }).click();
    await ops.page.getByLabel("Courier").fill("Delhivery");
    await ops.page.getByLabel("AWB").fill("2874 5510 3321");
    await ops.page.getByRole("button", { name: "Mark shipped" }).click();
    await expect(ops.page.getByText("Order marked as shipped.")).toBeVisible();
    await ops.page.getByRole("button", { name: "Mark delivered" }).click();
    await ops.page.getByRole("radio", { name: "Yes, cash collected" }).check();
    await ops.page.getByRole("button", { name: "Confirm delivery" }).click();
    await expect(ops.page.getByText("Order marked as delivered.")).toBeVisible();

    // The customer sees it.
    await page.goto(`/order/${number}`);
    await expect(page.getByRole("heading", { name: "Delivered", exact: true })).toBeVisible();
    await expect(page.getByText("Delhivery").first()).toBeVisible();

    expect(rxViolations()).toEqual([]);
    expect(ops.violations()).toEqual([]);
    expect(violations()).toEqual([]);
    expect(rxErrors()).toEqual([]);
    expect(ops.errors()).toEqual([]);
    expect(errors()).toEqual([]);
  } finally {
    await pharma.close();
    await ops.ctx.close();
  }
});

test("a prepaid order: an admin rejects its Rx, which cancels and refunds it at once", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const errors = collectConsoleErrors(page);
  const violations = await watchCspViolations(page);
  const shopper = await newShopper(page, baseURL);
  await seedCart(page, shopper, 2);
  await reachReview(page, "online");
  await page.getByRole("button", { name: "Place order" }).click();
  await pressOnFakeGateway(page, "Pay");
  await page.waitForURL(/\/order\/AAR-\d{4}-\d{5,}$/);
  const number = /AAR-\d{4}-\d{5,}/.exec(page.url())![0];
  await expect(page.getByText("Paid online", { exact: true }).first()).toBeVisible();
  const rxId = await rxIdOf(page);

  // An admin decides with no registration number (owner, 2026-12-19).
  const admin = await staffSession(browser, baseURL, "admin");
  try {
    const rx = admin.page;
    await openReview(rx, rxId);
    await rx.getByRole("tab", { name: "Reject" }).click();
    await rx.getByRole("radio", { name: "Illegible or blurry" }).check();
    await rx.getByRole("button", { name: "Reject", exact: true }).click();
    // It asks first, naming the order and the refund; nothing is sent until the answer.
    const ask = rx.getByRole("group", { name: "Reject this prescription?" });
    await expect(
      ask.getByText(new RegExp(`^${number} is cancelled and ₹.* refunded`)),
    ).toBeVisible();
    await ask.getByRole("button", { name: "Yes, reject" }).click();
    await expect(rx.getByText(new RegExp(`^Cancelled ${number}\\. Refund`))).toBeVisible();
    await expect(rx.getByText(/^E2E Admin \(Admin\), /)).toBeVisible();

    await page.goto(`/order/${number}`);
    await expect(page.getByRole("heading", { name: "Order cancelled" })).toBeVisible();
    await expect(page.getByText("We couldn’t approve your prescription, so")).toBeVisible();
    await expect(
      page.getByText("We couldn’t read the prescription clearly.").first(),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Upload a new prescription" })).toBeVisible();
    await expect(page.getByText(/^(Refund in progress|Refunded)$/).first()).toBeVisible();

    for (const seen of [admin.violations, violations]) expect(seen()).toEqual([]);
    expect(admin.errors()).toEqual([]);
    expect(errors()).toEqual([]);
  } finally {
    await admin.ctx.close();
  }
});

/** The catalogue seed's rows (`data/products.json`), for names and photo sources the page shows. */
type SeedProduct = { slug: string; name: string; imageSource: string };
const seedProducts = (
  JSON.parse(readFileSync(path.resolve(process.cwd(), "data/products.json"), "utf8")) as {
    products: SeedProduct[];
  }
).products;

test("an admin edits an MRP, the storefront follows, and the original is put back", async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  // A product no other spec reads a price of; the catalogue is shared, so the MRP goes back below.
  const slug = "oloage-kt";
  const name = seedProducts.find((p) => p.slug === slug)!.name;
  const admin = await staffSession(browser, baseURL, "admin");
  const { page } = admin;
  const origin = new URL(baseURL!).origin;
  const rupees = (paise: number) =>
    `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
  const read = async () => {
    const res = await page.request.get(`/api/admin/products/${slug}`);
    expect(res.status()).toBe(200);
    return ((await res.json()) as { product: { mrpPaise: number; updatedAt: string } }).product;
  };
  const original = (await read()).mrpPaise;
  try {
    await page.goto("/admin/products");
    const row = page.getByRole("row").filter({ hasText: name }).first();
    await row.click();
    const panel = page.getByRole("dialog").first();
    const mrp = panel.getByLabel("MRP (₹ per strip or bottle)");
    // About 2% more: far from the 25% that asks for a confirmation.
    const changed = Math.round((original * 1.02) / 100) * 100;
    expect(changed).not.toBe(original);
    await mrp.fill(String(changed / 100));
    await panel.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect((await read()).mrpPaise).toBe(changed);

    // The product page's price is the new MRP at 30% off (a bottle, sold singly), after a reload.
    await page.goto(`/product/${slug}`);
    await page.reload();
    const price = page.locator("[data-hierarchy=price]");
    await expect(price.locator(".stamp-mrp .dm")).toHaveText(`MRP ${rupees(changed)}`);
    await expect(price.locator(".stamp-price .dm")).toHaveText(
      rupees(saleUnit({ mrpPaise: changed, packLabel: "5 ml" }).unitPaise),
    );
    expect(admin.violations()).toEqual([]);
    expect(admin.errors()).toEqual([]);
  } finally {
    // Back through the same route, so the storefront's cache is expired too.
    const now = await read();
    if (now.mrpPaise !== original) {
      const res = await page.request.patch(`/api/admin/products/${slug}`, {
        headers: { origin, "content-type": "application/json" },
        data: { expectedUpdatedAt: now.updatedAt, mrpPaise: original },
      });
      expect(res.status()).toBe(200);
    }
    await admin.ctx.close();
  }
});

test("Needs photo swap lists a product whose photo is not Aarvion's own, and not one that is", async ({
  browser,
  baseURL,
}) => {
  const swap =
    seedProducts.find((p) => p.imageSource === "placeholder") ??
    seedProducts.find((p) => p.imageSource !== "aarvion")!;
  const own = seedProducts.find((p) => p.imageSource === "aarvion")!;
  const admin = await staffSession(browser, baseURL, "admin");
  try {
    const { page } = admin;
    await page.goto("/admin/products");
    await expect(page.getByRole("row").filter({ hasText: own.name }).first()).toBeVisible();
    await page.getByRole("button", { name: /Needs photo swap/ }).click();
    await expect(page).toHaveURL(/[?&]swap=1/);
    await expect(page.getByRole("row").filter({ hasText: swap.name }).first()).toBeVisible();
    await expect(page.getByRole("row").filter({ hasText: own.name })).toHaveCount(0);
    expect(admin.violations()).toEqual([]);
    expect(admin.errors()).toEqual([]);
  } finally {
    await admin.ctx.close();
  }
});

test("operations see no prescription data: the page says so and the API answers 403", async ({
  browser,
  baseURL,
}) => {
  const ops = await staffSession(browser, baseURL, "operations");
  try {
    const { page } = ops;
    await page.goto("/admin/prescriptions");
    await expect(page.getByText("Your role cannot open prescriptions.")).toBeVisible();
    await expect(page.getByRole("table")).toHaveCount(0);
    await expect(page.getByRole("link", { name: /^Open / })).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Primary" })).not.toContainText(
      "Prescriptions",
    );

    const res = await page.request.get("/api/admin/prescriptions?status=pending");
    expect(res.status()).toBe(403);
    expect(await res.json()).not.toHaveProperty("rows");
    // A prescription's file is fenced the same way.
    const file = await page.request.get(`/api/admin/prescriptions/${"a".repeat(24)}/file`);
    expect(file.status()).toBe(403);
    expect(ops.violations()).toEqual([]);
    expect(ops.errors()).toEqual([]);
  } finally {
    await ops.ctx.close();
  }
});

test("an admin opens every admin page: each loads its data with no failed list, error or CSP violation", async ({
  browser,
  baseURL,
}) => {
  const admin = await staffSession(browser, baseURL, "admin");
  try {
    const { page } = admin;
    for (const path of [
      "/admin",
      "/admin/prescriptions",
      "/admin/orders",
      "/admin/queues",
      "/admin/products",
      "/admin/staff",
      "/admin/notifications",
    ]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 }).first(), path).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expect(page.locator("main [role=alert]"), path).toHaveCount(0);
    }
    expect(admin.violations()).toEqual([]);
    expect(admin.errors()).toEqual([]);
  } finally {
    await admin.ctx.close();
  }
});

test("no admin page scrolls sideways on a 390 px phone (D24 visual pass)", async ({
  browser,
  baseURL,
}) => {
  const admin = await staffSession(browser, baseURL, "admin");
  try {
    const { page } = admin;
    await page.setViewportSize({ width: 390, height: 844 });
    for (const path of [
      "/admin",
      "/admin/prescriptions",
      "/admin/orders",
      "/admin/queues",
      "/admin/products",
      "/admin/staff",
      "/admin/notifications",
    ]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 }).first(), path).toBeVisible();
      await page.waitForLoadState("networkidle");
      // Wide tables scroll inside their own region; the page itself never does.
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, path).toBeLessThanOrEqual(0);
    }
  } finally {
    await admin.ctx.close();
  }
});

test("/admin is noindex in its header and in its page", async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, baseURL, "admin");
  try {
    const { page } = admin;
    const res = await page.goto("/admin");
    expect(res!.headers()["x-robots-tag"]).toBe("noindex, nofollow");
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    expect(admin.violations()).toEqual([]);
    expect(admin.errors()).toEqual([]);
  } finally {
    await admin.ctx.close();
  }
});
