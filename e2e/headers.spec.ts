import { existsSync } from "node:fs";
import { join } from "node:path";
import { type APIResponse, type Page, expect, test } from "@playwright/test";
import { PENDING_ROUTES } from "../src/config/routes";
import { INLINE_MODE, type RouteClass, buildCsp, classify } from "../src/config/security-headers";
import { RX_PAGE_COPY } from "../src/components/rx/rx-page-copy";
import { collectConsoleErrors } from "./helpers/console";
import { watchCspViolations } from "./helpers/csp";
import { samplePng, signInByApi, uploadRxFile } from "./helpers/rx-api";

/**
 * The security headers (src/config/security-headers.ts, H1) as the built server really sends them,
 * one request per route class, and the first document's CSP across client navigations (H2).
 *
 * To cover a new route class or path, add a row to ROUTE_ROWS (a `needs` entry skips it with its
 * reason until that file exists). Nothing else in this file changes: the expected header set is
 * computed from the class.
 */
const ROOT = process.cwd();
const checkoutPending = (PENDING_ROUTES as readonly string[]).includes("/checkout");

type Row = {
  path: string;
  cls: RouteClass;
  /** The expected status, or undefined where it depends on the session (admin pages). */
  status?: number;
  /** Skip the row, with this reason, until `file` (relative to the repo root) exists. */
  needs?: { file: string; reason: string };
  /** Headers this class carries on top of the common set. */
  extra?: Record<string, string>;
  /** A CSP other than the class's own, for a response whose framework sets it (`/_next/image`). */
  csp?: string | RegExp;
};

/** The admin CSP as `src/proxy.ts` builds it: the static one with a per-request nonce. */
function adminNonceCsp(): RegExp {
  const withNonce = buildCsp("admin", {
    dev: false,
    onVercel: false,
    inlineMode: INLINE_MODE,
    nonce: "NONCE",
  });
  const escaped = withNonce.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped.replace("NONCE", "[A-Za-z0-9+/=]+")}$`);
}

const ROUTE_ROWS: Row[] = [
  { path: "/", cls: "store", status: 200 },
  { path: "/product/sacuwin-100", cls: "store", status: 200 },
  { path: "/cart", cls: "store", status: 200 },
  { path: "/login", cls: "store", status: 200 },
  { path: "/legal/privacy", cls: "store", status: 200 },
  { path: "/no-such-page", cls: "store", status: 404 },
  // Classed `store` (a document-class source), but Next's image optimizer sets its own CSP on the
  // bytes it serves, a stricter one that replaces ours: still exactly one, still sandboxed.
  {
    path: "/_next/image?url=%2Fbrand%2Ficon-192.png&w=64&q=75",
    cls: "store",
    status: 200,
    csp: "script-src 'none'; frame-src 'none'; sandbox;",
  },
  // Outside /api, so it is a document (the dev outbox answers 200 where mocks are allowed).
  { path: "/dev/outbox?to=headers-e2e%40example.test", cls: "store", status: 200 },
  { path: "/api/health", cls: "api", status: 200 },
  {
    path: "/admin-viewer/pdf.html",
    cls: "adminViewer",
    needs: {
      file: "public/admin-viewer/pdf.html",
      reason: "D16 (the pdf.js viewer) is not on main yet",
    },
    extra: { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" },
  },
  {
    path: "/admin",
    cls: "admin",
    needs: { file: "src/app/(admin)/admin", reason: "D14 (the admin shell) is not on main yet" },
    extra: { "x-robots-tag": "noindex, nofollow" },
    // D14: src/proxy.ts sends a fresh-nonce CSP per request, replacing the static one.
    csp: adminNonceCsp(),
  },
];

const RX_FILE_CSP = "sandbox; default-src 'none'; img-src 'self'";

/** Every header a response of class `cls` must carry exactly once, with its value. */
function expectedHeaders(cls: RouteClass, extra: Row["extra"] = {}): Record<string, string> {
  const common = {
    "strict-transport-security": "max-age=63072000; includeSubDomains",
    "permissions-policy":
      'camera=(), microphone=(), geolocation=(), usb=(), payment=(self "https://api.razorpay.com")',
    "cross-origin-opener-policy": "same-origin-allow-popups",
    "x-frame-options": cls === "adminViewer" ? "SAMEORIGIN" : "DENY",
  };
  if (cls === "rxFile") {
    // The route's own set (rx-file route) plus the common ones the config adds (R3).
    return {
      ...common,
      "content-security-policy": RX_FILE_CSP,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    };
  }
  return {
    ...common,
    // `next start` is a production build outside Vercel: no 'unsafe-eval', no upgrade-insecure-requests.
    "content-security-policy": buildCsp(cls, {
      dev: false,
      onVercel: false,
      inlineMode: INLINE_MODE,
    }),
    "referrer-policy": "strict-origin-when-cross-origin",
    "x-content-type-options": "nosniff",
    ...extra,
  };
}

function expectHeaderSet(res: APIResponse, cls: RouteClass, row: Pick<Row, "extra" | "csp"> = {}) {
  const sent = res.headersArray().map((h) => h.name.toLowerCase());
  for (const [key, value] of Object.entries({
    ...expectedHeaders(cls, row.extra),
    ...(row.csp && { "content-security-policy": row.csp }),
  })) {
    expect(
      sent.filter((k) => k === key),
      `${key} appears once`,
    ).toHaveLength(1);
    if (value instanceof RegExp) expect(res.headers()[key], key).toMatch(value);
    else expect(res.headers()[key], key).toBe(value);
  }
  expect(sent, "x-powered-by").not.toContain("x-powered-by");
}

for (const row of ROUTE_ROWS) {
  test(`${row.path} (${row.cls}) carries its headers once`, async ({ request }) => {
    test.skip(!!row.needs && !existsSync(join(ROOT, row.needs.file)), row.needs?.reason);
    expect(classify(new URL(row.path, "http://x").pathname)).toBe(row.cls);
    const res = await request.get(row.path, { maxRedirects: 0 });
    if (row.status) expect(res.status()).toBe(row.status);
    expectHeaderSet(res, row.cls, row);
  });
}

test("/admin gets a new nonce on every request", async ({ request }) => {
  test.skip(
    !existsSync(join(ROOT, "src/app/(admin)/admin")),
    "D14 (the admin shell) is not on main yet",
  );
  const nonce = async () =>
    /'nonce-([^']+)'/.exec(
      (await request.get("/admin")).headers()["content-security-policy"] ?? "",
    )?.[1];
  const [a, b] = [await nonce(), await nonce()];
  expect(a).toBeTruthy();
  expect(b).toBeTruthy();
  expect(a).not.toBe(b);
});

test("a prescription file carries only its own CSP, no-referrer and nosniff, plus the common set", async ({
  request,
  baseURL,
}) => {
  const origin = new URL(baseURL!).origin;
  const ip = `198.51.100.${1 + Math.floor(Math.random() * 254)}`;
  await signInByApi(request, origin, ip);
  const rx = await uploadRxFile(request, origin, ip, await samplePng());
  const path = `/api/prescriptions/${rx.id}/file`;
  expect(classify(path)).toBe("rxFile");
  const res = await request.get(path);
  expect(res.status()).toBe(200);
  expectHeaderSet(res, "rxFile");
});

test("/login cannot be framed from another origin", async ({ page, baseURL }) => {
  const other = "https://other.example";
  await page.route(`${other}/**`, (route) => {
    const url = new URL(route.request().url());
    const body =
      url.pathname === "/inner"
        ? '<p id="inner">inner</p>'
        : `<iframe id="ours" src="${baseURL}/login"></iframe><iframe id="plain" src="${other}/inner"></iframe>`;
    return route.fulfill({ contentType: "text/html", body });
  });
  await page.goto(`${other}/page`);
  // Control: an iframe the browser may load does load, so the machinery works.
  await expect.poll(() => page.frames().some((f) => f.url() === `${other}/inner`)).toBe(true);
  // frame-ancestors 'none' (and X-Frame-Options: DENY): the frame ends on the browser's error page.
  await expect
    .poll(() =>
      page
        .frames()
        .filter((f) => f !== page.mainFrame() && f.url() !== `${other}/inner`)
        .map((f) => f.url()),
    )
    .toEqual(["chrome-error://chromewebdata/"]);
  expect(page.frames().some((f) => f.url().startsWith(`${baseURL}/login`))).toBe(false);
});

// ── The first document's CSP governs every client navigation (Review Focus 1) ──────────────

const ADD = { name: "Add to cart: Sacuwin 100" };
const injectScript = (page: Page, src: string) =>
  page.evaluate(
    (url) =>
      new Promise<string>((resolve) => {
        const s = document.createElement("script");
        s.onload = () => resolve("load");
        s.onerror = () => resolve("error");
        s.src = url;
        document.head.append(s);
      }),
    src,
  );

test("positive control: a script and a frame from a host outside the policy are reported", async ({
  page,
}) => {
  const violations = await watchCspViolations(page);
  await page.goto("/");
  expect(await injectScript(page, "https://blocked.example/x.js")).toBe("error");
  await page.evaluate(() => {
    const f = document.createElement("iframe");
    f.src = "https://blocked.example/frame";
    document.body.append(f);
  });
  await expect
    .poll(() => violations().map((v) => v.directive.replace(/-elem$/, "")))
    .toEqual(expect.arrayContaining(["script-src", "frame-src"]));
  expect(violations().every((v) => v.blocked.includes("blocked.example"))).toBe(true);
});

/** `/` → Add → the pill's drawer → View cart (a client navigation) → Checkout opens sign-in. */
async function homeToCheckout(page: Page) {
  const first = await page.goto("/");
  const csp = first!.headers()["content-security-policy"];
  // What the first document allows must cover Pay (Razorpay) and the Blob upload later on.
  expect(csp).toContain("https://checkout.razorpay.com");
  expect(csp).toContain("https://vercel.com/api/blob/");
  await page.evaluate(() => ((window as unknown as { __soft: number }).__soft = 1));
  await page.locator("#p-sacuwin-100").getByRole("button", ADD).click();
  await expect(page.locator(".sh-cart")).toHaveAttribute("aria-label", "Cart, 1 pack");
  await page.locator(".sh-cart").click();
  const drawer = page.getByRole("dialog", { name: /^Your cart/ });
  await drawer.getByRole("link", { name: "View cart" }).click();
  await expect(page).toHaveURL(/\/cart$/);
  // Still the same document: the navigation was client-side.
  expect(await page.evaluate(() => (window as unknown as { __soft?: number }).__soft)).toBe(1);
  await page.locator(".receipt a[data-checkout]").click();
  await expect(page.getByRole("dialog", { name: "Sign in" })).toBeVisible();
}

test("home → cart → Checkout, all by client navigation, breaks no CSP rule", async ({ page }) => {
  const errors = collectConsoleErrors(page);
  const violations = await watchCspViolations(page);
  await homeToCheckout(page);
  await page.waitForLoadState("networkidle");
  expect(violations()).toEqual([]);
  expect(errors()).toEqual([]);
});

test("… and sign-in lands on /checkout with no violation", async ({ page, request }) => {
  test.skip(checkoutPending, "/checkout is back in PENDING_ROUTES (it left in #388)");
  const violations = await watchCspViolations(page);
  const email = `e2e-hdr-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
  await page.setExtraHTTPHeaders({
    "x-real-ip": `198.51.100.${1 + Math.floor(Math.random() * 254)}`,
  });
  await homeToCheckout(page);
  const dialog = page.getByRole("dialog", { name: "Sign in" });
  await dialog.locator('label[for="dlg-via-email"]').click();
  await dialog.getByLabel("Email address").fill(email);
  await dialog.getByRole("button", { name: "Send code" }).click();
  await expect(dialog.getByRole("heading", { name: "Enter the code" })).toBeVisible({
    timeout: 15_000,
  });
  const outbox = await request.get(`/dev/outbox?to=${encodeURIComponent(email)}`);
  const { messages } = (await outbox.json()) as { messages: { payload: { text: string } }[] };
  await dialog.getByLabel("6-digit code").fill(/\d{6}/.exec(messages.at(-1)!.payload.text)![0]);
  await dialog.getByLabel("Full name").fill("E2E Headers");
  await dialog.getByRole("checkbox", { name: "I am 18 or older" }).check();
  await dialog.getByRole("checkbox", { name: /^I agree to the Terms of use/ }).check();
  await dialog.getByRole("button", { name: "Create account" }).click();
  await page.waitForURL(/\/checkout$/);
  await page.waitForLoadState("networkidle");
  expect(violations()).toEqual([]);
});

test("a store page reached by client navigation may load Checkout.js and frame Razorpay", async ({
  page,
}) => {
  // R5(b): the stub shows the policy allows both hosts, not what the real Checkout.js loads next
  // (that needs Razorpay test keys on a Preview: H16).
  const violations = await watchCspViolations(page);
  await page.route("https://checkout.razorpay.com/v1/checkout.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body: "" }),
  );
  await page.route("https://api.razorpay.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<p>razorpay stub</p>" }),
  );
  await page.goto("/");
  await page.locator("#p-sacuwin-100 a[href='/product/sacuwin-100']").first().click();
  await expect(page).toHaveURL(/\/product\/sacuwin-100$/);

  expect(await injectScript(page, "https://checkout.razorpay.com/v1/checkout.js")).toBe("load");
  await page.evaluate(() => {
    const f = document.createElement("iframe");
    f.src = "https://api.razorpay.com/v1/checkout/stub";
    document.body.append(f);
  });
  await expect
    .poll(() => page.frames().some((f) => f.url() === "https://api.razorpay.com/v1/checkout/stub"))
    .toBe(true);
  expect(violations()).toEqual([]);
});

test("a signed-in shopper reaches /account/prescriptions by client navigation with no violation", async ({
  page,
  baseURL,
}) => {
  const violations = await watchCspViolations(page);
  const errors = collectConsoleErrors(page);
  await signInByApi(
    page.request,
    new URL(baseURL!).origin,
    `198.51.100.${1 + Math.floor(Math.random() * 254)}`,
  );
  await page.goto("/");
  await page.locator("a.sh-rx").click();
  await expect(page).toHaveURL(/\/account\/prescriptions$/);
  await expect(page.getByRole("heading", { name: RX_PAGE_COPY.emptyTitle })).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(violations()).toEqual([]);
  expect(errors()).toEqual([]);
});

test("no page or API response advertises the framework", async ({ request }) => {
  for (const path of ["/", "/api/health", "/no-such-page"]) {
    const res = await request.get(path);
    expect(res.headers()["x-powered-by"], path).toBeUndefined();
  }
});
