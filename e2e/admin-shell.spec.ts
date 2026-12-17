import { expect, test, type Page } from "@playwright/test";
import { collectConsoleErrors } from "./helpers/console";

/**
 * The admin frame under its real headers (D14): a nonce-based CSP with 'strict-dynamic', pages
 * that hydrate under it, `X-Robots-Tag`, and a signed-out or customer visitor who gets a panel
 * and none of the admin UI. Staff sessions are covered by the component tests and the
 * `admin-guard` integration tests; the idle clock by `admin-gate.test.tsx`.
 */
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

const nonceOf = (csp: string) => /'nonce-([^']+)'/.exec(csp)?.[1];

test("/admin: a per-request nonce CSP, noindex, and a page that hydrates under it", async ({
  page,
}) => {
  const errors = collectConsoleErrors(page);
  const violations = await watchViolations(page);
  const res = await page.goto("/admin");
  const headers = res!.headers();
  const csp = headers["content-security-policy"] ?? "";
  expect(csp).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'(;|$)/);
  expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
  expect(csp).toContain("frame-ancestors 'none'");
  expect(headers["x-robots-tag"]).toBe("noindex, nofollow");
  expect(headers["x-frame-options"]).toBe("DENY");

  // Every script Next rendered carries the nonce of this very response.
  const nonce = nonceOf(csp)!;
  const scripts = await page.evaluate(() =>
    [...document.scripts].map((s) => s.getAttribute("nonce") || s.nonce),
  );
  expect(scripts.length).toBeGreaterThan(3);
  expect(new Set(scripts)).toEqual(new Set([nonce]));

  // Signed out: the sign-in panel, which only React can have put there (the gate loads /me).
  const signIn = page.getByRole("link", { name: "Sign in" });
  await expect(signIn).toHaveAttribute("href", "/login?next=%2Fadmin");
  await expect(page.getByRole("heading", { name: "Sign in to the staff admin" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Primary" })).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  expect(await violations()).toEqual([]);
  expect(errors().filter((e) => /Content Security Policy/i.test(e))).toEqual([]);

  const again = await page.request.get("/admin");
  expect(nonceOf(again.headers()["content-security-policy"]!)).not.toBe(nonce);
});

test("a path variant the proxy does not match still gets a CSP without 'unsafe-inline'", async ({
  request,
}) => {
  const csp = (await request.get("/ADMIN")).headers()["content-security-policy"] ?? "";
  expect(csp).toContain("script-src 'self';");
  expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
});

test("a customer session sees 'no staff access', not the admin UI", async ({ page }) => {
  await page.goto("/");
  const email = `e2e-admin-${Date.now()}@example.test`;
  const ip = `198.51.100.${1 + Math.floor(Math.random() * 254)}`;
  const post = (url: string, body: unknown) =>
    page.evaluate(
      async ({ url, body, ip }) => {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", "x-real-ip": ip },
          body: JSON.stringify(body),
        });
        return { status: res.status, body: await res.json() };
      },
      { url, body, ip },
    );
  expect((await post("/api/auth/otp/send", { channel: "email", identifier: email })).status).toBe(
    200,
  );
  const outbox = await page.request.get(`/dev/outbox?to=${encodeURIComponent(email)}`);
  const { messages } = (await outbox.json()) as { messages: { payload: { text: string } }[] };
  const code = /\d{6}/.exec(messages.at(-1)!.payload.text)![0];
  const signup = { name: "E2E Customer", adult: true, termsPrivacy: true, marketing: false };
  const verify = await post("/api/auth/otp/verify", {
    channel: "email",
    identifier: email,
    code,
    signup,
  });
  expect(verify.status).toBe(200);

  await page.goto("/admin");
  await expect(
    page.getByRole("heading", { name: "This account has no staff access." }),
  ).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Primary" })).toHaveCount(0);
  await expect(page.getByText("Staff admin")).toHaveCount(0);
  expect((await page.request.get("/api/admin/me")).status()).toBe(403);
  expect((await page.request.get("/api/admin/me")).headers()["x-robots-tag"]).toBe(
    "noindex, nofollow",
  );
});

test("an unknown /admin/<path> stays inside the admin layout, not the store's 404", async ({
  page,
}) => {
  // The status is 200: admin pages are a prerendered shell plus a request-time hole (the nonce
  // CSP needs it, see the layout), and a notFound() raised in the hole cannot change a status
  // already sent. The body still carries the 404 fallback and the page is noindex.
  const res = await page.goto("/admin/no-such-page");
  expect(res!.headers()["x-robots-tag"]).toBe("noindex, nofollow");
  // Signed out, the gate shows only its sign-in panel over the 404: no store header, footer or
  // search, and no admin content either.
  await expect(page.getByRole("heading", { name: "Sign in to the staff admin" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute(
    "href",
    "/login?next=%2Fadmin%2Fno-such-page",
  );
  await expect(page.getByRole("banner")).toHaveCount(0);
  await expect(page.getByRole("contentinfo")).toHaveCount(0);
  await expect(page.getByRole("search")).toHaveCount(0);
  await expect(page.locator(".admin-root")).toHaveCount(1);
  expect(await page.title()).not.toBe("Page not found · Aarvion Pharmaceuticals");
  // A deeper missing path takes the same route, and a real page is unaffected.
  const deeper = await page.request.get("/admin/orders/AAR-2026-00001/nope");
  expect(await deeper.text()).toContain("NEXT_HTTP_ERROR_FALLBACK;404");
  expect(await (await page.request.get("/admin")).text()).not.toContain(
    "NEXT_HTTP_ERROR_FALLBACK;404",
  );
});

test("/admin/prescriptions: hydrates under the admin CSP and shows only the sign-in panel signed out", async ({
  page,
}) => {
  const errors = collectConsoleErrors(page);
  const violations = await watchViolations(page);
  const res = await page.goto("/admin/prescriptions");
  const headers = res!.headers();
  expect(headers["content-security-policy"]).toMatch(/script-src 'self' 'nonce-[^']+'/);
  expect(headers["x-robots-tag"]).toBe("noindex, nofollow");
  await expect(page.getByRole("heading", { name: "Sign in to the staff admin" })).toBeVisible();
  // No patient data and no prescription UI reach a visitor who is not staff.
  await expect(page.getByRole("table")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Prescriptions" })).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  expect(await violations()).toEqual([]);
  expect(errors().filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
});

test("the prescription queue API answers a signed-out request 401 and no patient data", async ({
  request,
}) => {
  const res = await request.get("/api/admin/prescriptions?status=pending");
  expect(res.status()).toBe(401);
  expect(await res.text()).not.toMatch(/patientName|doctorName/);
});

test("/admin/prescriptions/<id>: hydrates under the admin CSP and shows only the sign-in panel signed out", async ({
  page,
}) => {
  const errors = collectConsoleErrors(page);
  const violations = await watchViolations(page);
  const res = await page.goto(`/admin/prescriptions/${"a".repeat(24)}`);
  expect(res!.headers()["content-security-policy"]).toMatch(/script-src 'self' 'nonce-[^']+'/);
  expect(res!.headers()["x-robots-tag"]).toBe("noindex, nofollow");
  await expect(page.getByRole("heading", { name: "Sign in to the staff admin" })).toBeVisible();
  // No patient data, no order items and no viewer frame reach a visitor who is not staff.
  await expect(page.getByRole("heading", { level: 1, name: /^[0-9a-f]{6}$/ })).toHaveCount(0);
  await expect(page.getByRole("table")).toHaveCount(0);
  await expect(page.locator("iframe")).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  expect(await violations()).toEqual([]);
  expect(errors().filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
});

test("one prescription's view and file answer a signed-out request 401 and no patient data", async ({
  request,
}) => {
  for (const url of [
    `/api/admin/prescriptions/${"a".repeat(24)}`,
    `/api/admin/prescriptions/${"a".repeat(24)}/file`,
  ]) {
    const res = await request.get(url);
    expect(res.status()).toBe(401);
    expect(await res.text()).not.toMatch(/patientName|doctorName/);
  }
});

test("/admin/orders: hydrates under the admin CSP and shows only the sign-in panel signed out", async ({
  page,
}) => {
  const errors = collectConsoleErrors(page);
  const violations = await watchViolations(page);
  const res = await page.goto("/admin/orders");
  const headers = res!.headers();
  expect(headers["content-security-policy"]).toMatch(/script-src 'self' 'nonce-[^']+'/);
  expect(headers["x-robots-tag"]).toBe("noindex, nofollow");
  await expect(page.getByRole("heading", { name: "Sign in to the staff admin" })).toBeVisible();
  // No order data and no order UI reach a visitor who is not staff.
  await expect(page.getByRole("table")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Orders", exact: true })).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  expect(await violations()).toEqual([]);
  expect(errors().filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
});

test("the orders API answers a signed-out request 401 and no order data", async ({ request }) => {
  const res = await request.get("/api/admin/orders");
  expect(res.status()).toBe(401);
  expect(await res.text()).not.toMatch(/AAR-\d{4}|customerName|address/);
});

test("/admin/orders/<number>: hydrates under the admin CSP and shows only the sign-in panel signed out", async ({
  page,
}) => {
  const errors = collectConsoleErrors(page);
  const violations = await watchViolations(page);
  const res = await page.goto("/admin/orders/AAR-2026-00041");
  expect(res!.headers()["content-security-policy"]).toMatch(/script-src 'self' 'nonce-[^']+'/);
  await expect(page.getByRole("heading", { name: "Sign in to the staff admin" })).toBeVisible();
  await expect(page.getByRole("heading", { name: /AAR-2026-00041/ })).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  expect(await violations()).toEqual([]);
  expect(errors().filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
});

test("the order detail API answers a signed-out request 401 and no order data", async ({
  request,
}) => {
  const res = await request.get("/api/admin/orders/AAR-2026-00041");
  expect(res.status()).toBe(401);
  expect(await res.text()).not.toMatch(/AAR-\d{4}|customerName|address/);
});

test("/admin/staff: hydrates under the admin CSP and shows only the sign-in panel signed out", async ({
  page,
}) => {
  const errors = collectConsoleErrors(page);
  const violations = await watchViolations(page);
  const res = await page.goto("/admin/staff");
  expect(res!.headers()["content-security-policy"]).toMatch(/script-src 'self' 'nonce-[^']+'/);
  await expect(page.getByRole("heading", { name: "Sign in to the staff admin" })).toBeVisible();
  // No staff list and no audit trail reach a visitor who is not staff.
  await expect(page.getByRole("table")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Audit trail" })).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  expect(await violations()).toEqual([]);
  expect(errors().filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
});

test("the staff and audit APIs answer a signed-out request 401 and no data", async ({
  request,
}) => {
  for (const url of [
    "/api/admin/staff",
    "/api/admin/audit",
    "/api/admin/audit?action=auth.login",
  ]) {
    const res = await request.get(url);
    expect(res.status()).toBe(401);
    expect(await res.text()).not.toMatch(/displayName|pharmacistRegNo|"rows"/);
  }
});

test("/admin/notifications: hydrates under the admin CSP and shows only the sign-in panel signed out", async ({
  page,
}) => {
  const errors = collectConsoleErrors(page);
  const violations = await watchViolations(page);
  const res = await page.goto("/admin/notifications");
  expect(res!.headers()["content-security-policy"]).toMatch(/script-src 'self' 'nonce-[^']+'/);
  await expect(page.getByRole("heading", { name: "Sign in to the staff admin" })).toBeVisible();
  // No message list reaches a visitor who is not staff.
  await expect(page.getByRole("table")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Dead notifications" })).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  expect(await violations()).toEqual([]);
  expect(errors().filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
});

test("the notification APIs answer a signed-out request 401 and no message data", async ({
  request,
}) => {
  for (const url of [
    "/api/admin/notifications?status=dead",
    "/api/admin/orders/AAR-2026-00041/notifications",
  ]) {
    const res = await request.get(url);
    expect(res.status()).toBe(401);
    expect(await res.text()).not.toMatch(/toMasked|orderNumber|"rows"/);
  }
  const post = await request.post(`/api/admin/notifications/${"a".repeat(24)}/resend`, {
    data: { confirmUnknownSms: false },
  });
  expect([401, 403]).toContain(post.status());
});
