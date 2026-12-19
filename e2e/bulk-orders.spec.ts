import AxeBuilder from "@axe-core/playwright";
import { type Page, expect, test } from "@playwright/test";
import { collectConsoleErrors } from "./helpers/console";
import { watchCspViolations } from "./helpers/csp";
import { cronUntilDelivered } from "./helpers/outbox";

/**
 * The bulk-order enquiry form (B1) against the built server: from a product page's "Buying in
 * bulk?" link through the real route to the inbox email in the dev outbox (no `ENQUIRY_INBOX` in
 * the e2e build, mock email: the dev sink), plus axe at 390 and 1440 on the empty, invalid and sent
 * states. Each test posts from its own `x-real-ip` (5 posts an hour per IP).
 */
/** `DEV_ENQUIRY_INBOX` in `src/server/notifications/templates.ts`. */
const DEV_ENQUIRY_INBOX = "bulk-enquiries@aarvion.test";
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

async function axe(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  return violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
}

async function ownIp(page: Page) {
  await page.setExtraHTTPHeaders({
    "x-real-ip": `203.0.113.${1 + Math.floor(Math.random() * 254)}`,
  });
}

async function fill(page: Page, email: string) {
  await page.getByLabel("Your name").fill("Asha Verma");
  await page.getByLabel("Mobile number").fill("+91 98765 43210");
  await page.getByLabel("Email address").fill(email);
}

test.describe.configure({ timeout: 90_000 });

test("an enquiry from a product page reaches the inbox", async ({ page, request }) => {
  const errors = collectConsoleErrors(page);
  const csp = await watchCspViolations(page);
  await ownIp(page);
  const email = `bulk-${Date.now()}@example.com`;

  await page.goto("/product/sacuwin-100");
  await page.getByRole("link", { name: "Buying in bulk?" }).click();
  await expect(page).toHaveURL(/\/bulk-orders\?product=sacuwin-100$/);
  const box = page.getByLabel("What do you need?");
  await expect(box).toHaveValue(/^Product: Sacuwin 100\n/);
  await fill(page, email);
  await box.press("ControlOrMeta+End");
  await box.pressSequentially("Forty packs a month for our clinic.");
  await page.getByRole("button", { name: "Send enquiry" }).click();

  await expect(
    page.getByRole("heading", { name: "Thank you. We have your enquiry." }),
  ).toBeFocused();
  const sent = await cronUntilDelivered(
    request,
    DEV_ENQUIRY_INBOX,
    (m) => m.channel === "email" && (m.payload.text ?? "").includes(email),
  );
  expect(sent.payload.subject).toBe("New bulk-order enquiry: sacuwin-100");
  expect(sent.payload.text).toContain("Forty packs a month for our clinic.");
  const ack = await cronUntilDelivered(request, email, (m) => m.channel === "email");
  expect(ack.payload.subject).toBe("We have received your bulk-order enquiry");
  expect(ack.payload.text).toContain("Hello Asha,");
  expect(ack.payload.text).not.toContain("Forty packs");
  expect(errors()).toEqual([]);
  expect(csp()).toEqual([]);
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
]) {
  test(`axe finds nothing on the empty, invalid and sent form at ${viewport.width}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await ownIp(page);
    await page.goto("/bulk-orders");
    // Send is disabled until hydration; axe runs once it is enabled and its colour has settled.
    await expect(page.getByRole("button", { name: "Send enquiry" })).toBeEnabled();
    await page.waitForFunction(() => document.getAnimations().length === 0);
    expect(await axe(page)).toEqual([]);

    await page.getByRole("button", { name: "Send enquiry" }).click();
    await expect(page.getByRole("group", { name: "There are 4 problems" })).toBeFocused();
    expect(await axe(page)).toEqual([]);

    await fill(page, `axe-${viewport.width}-${Date.now()}@example.com`);
    await page.getByLabel("What do you need?").fill("Twenty packs a month.");
    await page.getByRole("button", { name: "Send enquiry" }).click();
    await expect(
      page.getByRole("heading", { name: "Thank you. We have your enquiry." }),
    ).toBeFocused();
    expect(await axe(page)).toEqual([]);
  });
}

test("text typed before the page is ready stays, and the account fills the rest", async ({
  page,
}) => {
  const user = { id: "x", role: "customer", name: "Asha", phone: "+919876543210", email: null };
  await page.route("**/api/auth/session", (r) => r.fulfill({ json: { user } }));
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/_next/static/chunks/**", (r) => held.then(() => r.continue()));
  await page.goto("/bulk-orders?product=sacuwin-100", { waitUntil: "commit" });
  await page.getByLabel("Your name").fill("Bob Early");
  release();
  await expect(page.getByLabel("Mobile number")).toHaveValue("9876543210");
  await expect(page.getByLabel("Your name")).toHaveValue("Bob Early");
  await expect(page.getByLabel("What do you need?")).toHaveValue(/^Product: Sacuwin 100/);
});

// Send is disabled until the form hydrates. A colour fade there leaves its text unreadable half-way,
// and axe on /bulk-orders caught it at random.
test("Send does not fade its colours when it is enabled", async ({ page }) => {
  await page.goto("/bulk-orders");
  const send = page.getByRole("button", { name: "Send enquiry" });
  await expect(send).toBeEnabled();
  await expect(send).not.toHaveCSS("transition-property", /color|background|all/);
  await expect(send).toHaveCSS("transition-property", /transform/);
});
