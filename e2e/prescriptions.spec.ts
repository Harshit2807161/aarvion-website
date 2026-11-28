import { type APIRequestContext, type Locator, type Page, expect, test } from "@playwright/test";
import sharp from "sharp";
import { RX_COPY } from "../src/components/rx/rx-copy";
import { RX_PAGE_COPY as C } from "../src/components/rx/rx-page-copy";
import { ROUTES } from "../src/config/routes";
import { collectConsoleErrors } from "./helpers/console";

/**
 * /account/prescriptions end to end against the built server (FILE_STORE=memory, mock OTP, codes
 * from /dev/outbox): the signed-out panel, sign-in through the header dialog, an upload through the
 * real form, View through the R5 file route, another shopper's 404, a server-side file refusal,
 * and (R6 E-M1) the form's 401 → sign-in → focus back on Send. Each run uses fresh addresses and
 * its own client IPs (`x-real-ip`), so no rate limit is shared with other specs.
 */

const randomIp = () => `198.51.100.${1 + Math.floor(Math.random() * 254)}`;
const freshEmail = (tag: string) =>
  `e2e-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;

async function lastCode(request: APIRequestContext, email: string): Promise<string> {
  let code: string | undefined;
  await expect
    .poll(async () => {
      const res = await request.get(`/dev/outbox?to=${encodeURIComponent(email)}`);
      const { messages } = (await res.json()) as { messages: { payload: { text: string } }[] };
      code = /\d{6}/.exec(messages.at(-1)!.payload.text)?.[0];
      return code;
    })
    .toMatch(/^\d{6}$/);
  return code!;
}

/** The server's resend cooldown per address (OTP_RESEND_COOLDOWN_MS), plus a margin. */
const RESEND_COOLDOWN_MS = 31_000;
const lastSend = new Map<string, number>();

/**
 * Signs in through the open header dialog by email; a new address also fills the profile step.
 * A second send to the same address inside the cooldown would show the code step without a new
 * code, so it waits the cooldown out first.
 */
async function signInInDialog(page: Page, email: string, isNew: boolean) {
  const dialog = page.getByRole("dialog", { name: "Sign in" });
  await expect(dialog).toBeVisible();
  const wait = (lastSend.get(email) ?? 0) + RESEND_COOLDOWN_MS - Date.now();
  if (wait > 0) await page.waitForTimeout(wait);
  lastSend.set(email, Date.now());
  await dialog.locator('label[for="dlg-via-email"]').click();
  await dialog.getByLabel("Email address").fill(email);
  await dialog.getByRole("button", { name: "Send code" }).click();
  // The code step shows once the send has answered, so the outbox already holds its code.
  await expect(dialog.getByRole("heading", { name: "Enter the code" })).toBeVisible({
    timeout: 15_000,
  });
  await dialog.getByLabel("6-digit code").fill(await lastCode(page.request, email));
  if (isNew) {
    await dialog.getByLabel("Full name").fill("E2E Rx Page");
    await dialog.getByRole("checkbox", { name: "I am 18 or older" }).check();
    await dialog.getByRole("checkbox", { name: /^I agree to the Terms of use/ }).check();
    await dialog.getByRole("button", { name: "Create account" }).click();
  }
  await expect(dialog).toHaveCount(0);
}

/** Signs a new address up through the API, so `request` (and its browser context) holds a session. */
async function signUpByApi(request: APIRequestContext, ip: string, origin: string) {
  const email = freshEmail("rx-other");
  const headers = { "x-real-ip": ip, origin };
  expect(
    (
      await request.post("/api/auth/otp/send", {
        headers,
        data: { channel: "email", identifier: email },
      })
    ).status(),
  ).toBe(200);
  const signup = { name: "E2E Other", adult: true, termsPrivacy: true, marketing: false };
  const verify = await request.post("/api/auth/otp/verify", {
    headers,
    data: { channel: "email", identifier: email, code: await lastCode(request, email), signup },
  });
  expect(verify.status()).toBe(200);
}

/** Opens the form (if closed), picks `file`, names the patient and ticks the declaration. */
async function fillForm(page: Page, file: { name: string; mimeType: string; buffer: Buffer }) {
  const toggle = page.getByRole("button", { name: C.upload });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.click();
    await expect(page.getByRole("heading", { name: C.formTitle })).toBeFocused();
  }
  const form = page.locator("form#rx-form");
  await form.locator("input[type=file]:not([capture])").setInputFiles(file);
  await expect(form.getByText(/ready to send$/)).toBeVisible();
  await form.getByLabel(RX_COPY.patientLabel).fill("Asha Rao");
  await form.getByRole("checkbox", { name: RX_COPY.declaration }).check();
  return form;
}

const items = (page: Page): Locator => page.locator("ul.rx-list > li.rx-item");

test("signed out, the page asks the shopper to sign in", async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-real-ip": randomIp() });
  const errors = collectConsoleErrors(page);
  const res = await page.goto(ROUTES.uploadRx);
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: C.signInTitle })).toBeVisible();
  await expect(page.getByRole("main").getByRole("link", { name: C.signIn })).toHaveAttribute(
    "href",
    "/login?next=%2Faccount%2Fprescriptions",
  );
  expect(errors()).toEqual([]);
});

test("sign in, upload, view, keep it private, refuse a fake photo, and resume after a 401", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const ip = randomIp();
  await page.setExtraHTTPHeaders({ "x-real-ip": ip });
  const errors = collectConsoleErrors(page);
  const email = freshEmail("rx-page");

  // Signed out: the page's Sign in opens the header dialog (the pill must be listening first).
  const asked = page.waitForResponse((r) => r.url().endsWith("/api/auth/session"));
  await page.goto(ROUTES.uploadRx);
  await asked;
  await page.getByRole("main").getByRole("link", { name: C.signIn }).click();
  await signInInDialog(page, email, true);
  await expect(page).toHaveURL(/\/account\/prescriptions$/);
  await expect(page.getByRole("heading", { name: C.emptyTitle })).toBeVisible();
  // Review M2: the panel's Sign in is gone, so focus lands on the list heading, not the pill.
  await expect(page.getByRole("heading", { level: 2, name: C.title })).toBeFocused();

  // Upload a real photo through the form.
  const png = await sharp({
    create: { width: 1200, height: 1600, channels: 3, background: { r: 230, g: 225, b: 215 } },
  })
    .png()
    .toBuffer();
  const form = await fillForm(page, { name: "rx.png", mimeType: "image/png", buffer: png });
  await form.getByRole("button", { name: RX_COPY.submit }).click();
  await expect(items(page)).toHaveCount(1);
  await expect(items(page).first()).toContainText("Asha Rao");
  await expect(items(page).first()).toContainText(C.underReview);
  await expect(page.locator("form#rx-form")).toHaveCount(0);

  // View opens the R5 file route in a new tab.
  const view = items(page)
    .first()
    .getByRole("link", { name: `${C.view} ${C.newTab}` });
  const fileUrl = new URL((await view.getAttribute("href"))!, page.url()).href;
  const served = page.context().waitForEvent("response", (r) => r.url() === fileUrl);
  const popup = page.waitForEvent("popup");
  await view.click();
  const file = await served;
  expect(file.status()).toBe(200);
  expect(file.headers()["content-type"]).toBe("image/webp");
  expect(file.headers()["x-content-type-options"]).toBe("nosniff");
  await (await popup).close();

  // Another shopper's same-origin fetch of that file is a 404.
  const other = await browser.newContext({ extraHTTPHeaders: { "x-real-ip": randomIp() } });
  try {
    const otherPage = await other.newPage();
    await signUpByApi(other.request, randomIp(), new URL(page.url()).origin);
    await otherPage.goto(ROUTES.contact);
    const status = await otherPage.evaluate(
      async (url) => (await fetch(url, { cache: "no-store" })).status,
      fileUrl,
    );
    expect(status).toBe(404);
  } finally {
    await other.close();
  }

  // Text bytes named .jpg pass the client's check by extension; the server refuses them.
  const fake = await fillForm(page, {
    name: "note.jpg",
    mimeType: "text/plain",
    buffer: Buffer.from("this is a text file, not a photo\n".repeat(64)),
  });
  await fake.getByRole("button", { name: RX_COPY.submit }).click();
  await expect(fake.getByText(RX_COPY.unsupported("note.jpg"))).toBeVisible();
  await expect(items(page)).toHaveCount(1);

  // R6 E-M1: the session ends, Send gets a 401, the dialog signs the shopper in again, and focus
  // comes back to Send (the real dialog beside the real form); Send then finishes the upload.
  await fillForm(page, { name: "rx2.png", mimeType: "image/png", buffer: png });
  await page.context().clearCookies();
  await page.locator("#rx-send").click();
  await signInInDialog(page, email, false);
  await expect(page.locator("#rx-send")).toBeFocused();
  await expect(page.locator("form#rx-form")).toContainText(RX_COPY.signedIn);
  await page.keyboard.press("Enter");
  await expect(items(page)).toHaveCount(2);

  // Chrome logs the answers this test asks for, and nothing else may appear: the new address's
  // first verify (409, the profile step), the fake photo's refusal (422) and the ended session (401).
  const expected = /^Failed to load resource: the server responded with a status of (401|409|422) /;
  expect(errors().filter((e) => !expected.test(e))).toEqual([]);
});
