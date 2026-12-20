import { expect, test } from "@playwright/test";
import { readOutbox } from "./helpers/outbox";

/**
 * The email-only launch (`SMS_PROVIDER=none`), on the second server `playwright.config.ts` starts
 * from the same build. Only what that server decides per request is checked here: the /login card
 * and the code routes. Static pages were built with SMS on; `src/app/sms-off-pages.test.tsx` and
 * the component tests cover those with SMS off.
 */
const ORIGIN = process.env.E2E_SMS_OFF_ORIGIN!;
test.use({ baseURL: ORIGIN });

test("with SMS off, /login asks for an email alone and a phone code is refused", async ({
  page,
  request,
}) => {
  test.setTimeout(60_000);
  const email = `e2e-sms-off-${Date.now()}@example.test`;
  const ip = `198.51.100.${1 + Math.floor(Math.random() * 254)}`;
  await page.setExtraHTTPHeaders({ "x-real-ip": ip });

  for (const path of ["send", "verify"]) {
    const res = await request.post(`/api/auth/otp/${path}`, {
      headers: { origin: ORIGIN, "x-real-ip": ip },
      data: { channel: "phone", identifier: "9876543210", code: "123456" },
    });
    expect(res.status(), path).toBe(403);
    expect(await res.json()).toEqual({ error: "phone_codes_off" });
  }

  await page.goto("/login?next=/legal/terms");
  const card = page.locator("#signin");
  await expect(card.getByLabel("Email address")).toBeVisible();
  await expect(card.getByText("Mobile")).toHaveCount(0);
  await card.getByLabel("Email address").fill(email);
  await card.getByRole("button", { name: "Send code" }).click();
  await expect(card.getByRole("heading", { name: "Enter the code" })).toBeVisible();
  const [sent] = await readOutbox(request, email);
  await card.getByLabel("6-digit code").fill(/\d{6}/.exec(sent!.payload.text!)![0]);
  await expect(card.getByText("Optional. By email.")).toBeVisible();
  await card.getByLabel("Full name").fill("E2E Email");
  await card.getByRole("checkbox", { name: "I am 18 or older" }).check();
  await card.getByRole("checkbox", { name: /^I agree to the Terms of use/ }).check();
  await card.getByRole("button", { name: "Create account" }).click();
  await page.waitForURL("**/legal/terms");
  await expect(page.locator("[data-account-pill]")).toHaveAccessibleName("Your account");
});
