import { expect, test } from "@playwright/test";

test("OTP login: send, read the code from the dev outbox, verify, /me, logout", async ({
  page,
  request,
  context,
  baseURL,
}) => {
  const origin = new URL(baseURL!).origin;
  await page.goto("/");
  const email = `e2e-${Date.now()}@example.test`;
  const ip = `198.51.100.${1 + Math.floor(Math.random() * 254)}`;

  const send = await page.evaluate(
    async ({ email, ip }) => {
      const res = await fetch("/api/auth/otp/send", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": ip },
        body: JSON.stringify({ channel: "email", identifier: email }),
      });
      return { status: res.status, body: await res.json() };
    },
    { email, ip },
  );
  expect(send).toEqual({ status: 200, body: { ok: true, resendAfterSec: 30 } });

  const outbox = await request.get(`/dev/outbox?to=${encodeURIComponent(email)}`);
  expect(outbox.status()).toBe(200);
  const { messages } = (await outbox.json()) as { messages: { payload: { text: string } }[] };
  const code = /\d{6}/.exec(messages.at(-1)!.payload.text)?.[0];
  expect(code).toBeDefined();

  // The address is new, so the verify carries the sign-up details (without them it is 409).
  const signup = { name: "E2E Shopper", adult: true, termsPrivacy: true, marketing: false };
  const verify = await page.evaluate(
    async ({ email, ip, code, signup }) => {
      const res = await fetch("/api/auth/otp/verify", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": ip },
        body: JSON.stringify({ channel: "email", identifier: email, code, signup }),
      });
      return { status: res.status, body: await res.json() };
    },
    { email, ip, code: code!, signup },
  );
  expect(verify.status).toBe(200);
  expect(verify.body.user.email).toBe(email);
  expect(verify.body.user.name).toBe("E2E Shopper");

  const cookie = (await context.cookies()).find((c) => c.name === "__Host-aarv_sid");
  expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", path: "/" });

  expect((await page.request.get("/api/auth/me")).status()).toBe(200);
  const logout = await page.request.post("/api/auth/logout", {
    headers: { origin },
  });
  expect(logout.status()).toBe(204);
  expect((await page.request.get("/api/auth/me")).status()).toBe(401);
});

test("Sign out under the account rail ends the session and the private page", async ({
  page,
  request,
  browser,
  baseURL,
}) => {
  // The same-origin check wants an Origin header on every POST; it is the server the run targets.
  const origin = new URL(baseURL!).origin;
  const ip = `198.51.100.${1 + Math.floor(Math.random() * 254)}`;
  const email = `e2e-out-${Date.now()}@example.test`;
  await page.setExtraHTTPHeaders({ "x-real-ip": ip });
  await page.goto("/");
  const send = await page.request.post("/api/auth/otp/send", {
    headers: { origin },
    data: { channel: "email", identifier: email },
  });
  expect(send.status()).toBe(200);
  const { messages } = (await (
    await request.get(`/dev/outbox?to=${encodeURIComponent(email)}`)
  ).json()) as { messages: { payload: { text: string } }[] };
  const code = /\d{6}/.exec(messages.at(-1)!.payload.text)![0];
  const signup = { name: "E2E Leaver", adult: true, termsPrivacy: true, marketing: false };
  const verify = await page.request.post("/api/auth/otp/verify", {
    headers: { origin },
    data: { channel: "email", identifier: email, code, signup },
  });
  expect(verify.status()).toBe(200);
  const cookie = (await page.context().cookies()).find((c) => c.name === "__Host-aarv_sid")!;

  await page.goto("/account/prescriptions");
  const rail = page.getByRole("navigation", { name: "Your account" });
  await expect(rail.getByRole("link", { name: "Prescriptions" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("link", { name: "Sign in" }).first()).toBeVisible();
  expect((await page.request.get("/api/auth/me")).status()).toBe(401);

  // The server dropped the session: the old cookie, replayed, is refused.
  const replay = await browser.newContext({ extraHTTPHeaders: { "x-real-ip": ip } });
  await replay.addCookies([cookie]);
  expect((await replay.request.get(`${origin}/api/auth/me`)).status()).toBe(401);
  await replay.close();

  await page.goto("/account/prescriptions");
  await expect(
    page.getByRole("heading", { name: "Sign in to upload a prescription" }),
  ).toBeVisible();
  await expect(page.getByText("E2E Leaver")).toHaveCount(0);
});
