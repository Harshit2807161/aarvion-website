import { type Page, expect, test } from "@playwright/test";
import { ROUTES } from "../src/config/routes";
import { collectConsoleErrors } from "./helpers/console";

/**
 * The security headers (src/config/security-headers.ts) must not break a page silently: each
 * document below loads under its CSP, hydrates (Next's inline bootstrap is allowed) and fires
 * no `securitypolicyviolation`. H2 adds the per-class header checks and the soft-navigation
 * Razorpay and Blob checks. The admin documents (nonce CSP from src/proxy.ts) are in
 * admin-shell.spec.ts.
 */
const DOCUMENTS = [
  "/",
  ROUTES.product("sacuwin-100"),
  ROUTES.cart,
  ROUTES.checkout,
  ROUTES.login,
  ROUTES.uploadRx, // signed out: the sign-in prompt
  "/dev/pay/order_E2Ecspsmoke01?number=AAR-2611-00001", // the fake pay page's document (404 body)
];

async function watchViolations(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener("securitypolicyviolation", (e) =>
      w.__csp.push(`${e.violatedDirective} ${e.blockedURI || "inline"}`),
    );
  });
  return () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
}

/** True once React has attached to the server HTML (it sets `__reactFiber…` on elements). */
const hydrated = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("body *")].some((el) =>
      Object.keys(el).some((k) => k.startsWith("__reactFiber")),
    ),
  );

for (const path of DOCUMENTS) {
  test(`${path} loads and hydrates under its CSP`, async ({ page }) => {
    const errors = collectConsoleErrors(page);
    const violations = await watchViolations(page);
    const res = await page.goto(path);
    const csp = res!.headers()["content-security-policy"] ?? "";
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("script-src 'self' 'unsafe-inline' https://checkout.razorpay.com");
    expect(res!.headers()["x-frame-options"]).toBe("DENY");
    expect(res!.headers()["x-powered-by"]).toBeUndefined();
    await expect.poll(() => hydrated(page)).toBe(true);
    await page.waitForLoadState("networkidle");
    expect(await violations()).toEqual([]);
    // Only CSP errors: signed out, /checkout's client fetches answer 401 by design.
    expect(errors().filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
  });
}

test("the API answers with the API policy and the common headers", async ({ request }) => {
  const res = await request.get("/api/health");
  expect(res.headers()["content-security-policy"]).toBe(
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  );
  expect(res.headers()["strict-transport-security"]).toBe("max-age=63072000; includeSubDomains");
  expect(res.headers()["x-content-type-options"]).toBe("nosniff");
});
