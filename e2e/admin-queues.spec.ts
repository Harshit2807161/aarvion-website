import { expect, test, type Page } from "@playwright/test";
import { MongoClient } from "mongodb";
import { collectConsoleErrors } from "./helpers/console";
import { newShopper, placeCodOrder } from "./helpers/checkout";
import { signInByApi } from "./helpers/rx-api";
import { e2eDbName } from "./helpers/db";

/**
 * The staff queues page (D19) under its real headers: signed out it shows only the sign-in panel;
 * an operations user sees one section per dashboard queue, under the ids the dashboard links to,
 * with no CSP violation, and one action end to end: a delivered COD order whose cash is not recorded
 * is marked collected from its section, through the real route and the reload. The other rows and
 * actions are pinned by `queues.test.tsx` and `queue-actions.test.tsx`, the money paths by the
 * `admin-queues` and `admin-returns` integration tests.
 */
const URI =
  process.env.MONGODB_URI ?? "mongodb://localhost:27017/?replicaSet=rs0&directConnection=true";
const DB = e2eDbName();
const SECTIONS = [
  ["mismatches", "Payment mismatches"],
  ["checkBlocked", "Payment checks blocked"],
  ["refundsBlocked", "Refunds blocked"],
  ["codToCollect", "COD to collect"],
  ["returnsOpen", "Returns"],
  ["returnsCashDue", "COD return cash to hand back"],
  ["rxLapsed", "Orders on a lapsed prescription"],
  ["deadNotifications", "Failed messages"],
] as const;

async function watchViolations(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener("securitypolicyviolation", (e) =>
      w.__csp.push(`${e.violatedDirective} ${e.blockedURI || "inline"}`),
    );
  });
  return () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
}

/** An operations user inserted with the staff role, then signed in by OTP like any returning user. */
async function signInOperations(page: Page, baseURL: string) {
  const email = `e2e-ops-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
  const client = new MongoClient(URI, { serverSelectionTimeoutMS: 5_000 });
  try {
    const now = new Date();
    await client
      .db(DB)
      .collection("users")
      .insertOne({
        email,
        emailVerifiedAt: now,
        name: "E2E Operations",
        role: "operations",
        staff: { displayName: "E2E Operations", pharmacistRegNo: null },
        createdAt: now,
        updatedAt: now,
        lastLoginAt: now,
      });
  } finally {
    await client.close();
  }
  const ip = `198.51.100.${1 + Math.floor(Math.random() * 254)}`;
  await signInByApi(page.request, new URL(baseURL).origin, ip, email);
}

test("/admin/queues: signed out, only the sign-in panel under the admin CSP", async ({ page }) => {
  const errors = collectConsoleErrors(page);
  const violations = await watchViolations(page);
  const res = await page.goto("/admin/queues");
  expect(res!.headers()["content-security-policy"]).toMatch(/script-src 'self' 'nonce-[^']+'/);
  expect(res!.headers()["x-robots-tag"]).toBe("noindex, nofollow");
  await expect(page.getByRole("heading", { name: "Sign in to the staff admin" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Queues", exact: true })).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  expect(await violations()).toEqual([]);
  expect(errors().filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
});

test("/admin/queues: operations see every queue section under the dashboard's ids", async ({
  page,
  baseURL,
}) => {
  const violations = await watchViolations(page);
  await signInOperations(page, baseURL!);
  await page.goto("/admin/queues#refundsBlocked");
  await expect(page.getByRole("heading", { level: 1, name: "Queues" })).toBeVisible();
  for (const [id, title] of SECTIONS) {
    const section = page.locator(`section#${id}`);
    await expect(
      section.getByRole("heading", { level: 2, name: title, exact: true }),
    ).toBeVisible();
  }
  await expect(page.getByRole("navigation", { name: "Primary" })).toContainText("Queues");
  await page.waitForLoadState("networkidle");
  await expect(page.locator("main [role=alert]")).toHaveCount(0); // every list loaded
  expect(await violations()).toEqual([]);
});

test("/admin/queues: operations mark a delivered COD order's cash collected from its section", async ({
  page,
  browser,
  baseURL,
}) => {
  // A real COD order through checkout, then delivered in the store (the courier's part). Its
  // `updatedAt` is far in the past, so it is among the oldest rows the section shows (50 a page).
  const shopper = await newShopper(page, baseURL);
  const number = await placeCodOrder(page, shopper);
  const client = new MongoClient(URI, { serverSelectionTimeoutMS: 5_000 });
  const orders = client.db(DB).collection("orders");
  const ctx = await browser.newContext({ baseURL });
  try {
    const delivered = new Date("2000-01-01T00:00:00Z");
    await orders.updateOne(
      { number },
      {
        $set: { status: "delivered", updatedAt: delivered, "payment.codCollectedAt": null },
        $push: {
          statusHistory: { from: "shipped", to: "delivered", at: delivered, by: "staff" },
        } as never,
        $inc: { rev: 1 },
      },
    );
    const ops = await ctx.newPage();
    const violations = await watchViolations(ops);
    await signInOperations(ops, baseURL!);
    await ops.goto("/admin/queues#codToCollect");
    const section = ops.locator("section#codToCollect");
    const row = section.getByRole("row").filter({ hasText: number });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "Mark COD collected" }).click();
    await row.getByRole("button", { name: "Confirm" }).click();
    await expect(section.getByRole("status")).toHaveText("Cash recorded as collected.");
    // The section reads its list again: the order has left the queue.
    await expect(section.getByRole("row").filter({ hasText: number })).toHaveCount(0);
    const stored = await orders.findOne({ number });
    expect(stored?.payment.codCollectedAt).toBeInstanceOf(Date);
    expect(await violations()).toEqual([]);
  } finally {
    await ctx.close();
    await client.close();
  }
});
