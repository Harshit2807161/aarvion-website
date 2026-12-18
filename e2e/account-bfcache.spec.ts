import { type Page, test } from "@playwright/test";
import { ACCOUNT_COPY as C } from "../src/components/account/account-copy";
import { ACCOUNT_ROUTES } from "../src/components/account/account-routes";
import { LOGIN_COPY } from "../src/components/auth/login-copy";
import { collectConsoleErrors } from "./helpers/console";
import { ROUTES } from "../src/config/routes";
import { ORDER_COPY } from "../src/components/orders/order-copy";
import { expect, newShopper, placeCodOrder } from "./helpers/checkout";

/**
 * Back after Sign out on a shared device (P12 I1): the account page the browser restores from its
 * back/forward cache must not show the last shopper's data. Playwright's default Chromium never
 * restores from that cache: it is launched with `--disable-back-forward-cache`, and its headless
 * shell refuses the cache anyway (`BackForwardCacheDisabledForDelegate`, seen through CDP). So this
 * file runs the full Chromium build (`channel: "chromium"`, installed with `playwright install
 * chromium`) without that flag. Those are worker options, so they sit at the top of this file and
 * not in account.spec.ts. Back is then a real restore, as on a shopper's phone, and the test checks
 * that it was one. A restore fires no `load`, so Back waits only for the commit.
 */
test.use({
  channel: "chromium",
  launchOptions: { ignoreDefaultArgs: ["--disable-back-forward-cache"] },
});
test.describe.configure({ timeout: 90_000 });

const signOut = (page: Page) =>
  page.locator(".acct-side").getByRole("button", { name: LOGIN_COPY.signOut });

// The cart may re-read itself on the restored page before the reload and get its 401 (it then
// says "You've been signed out"): only that one URL's 401 is let through.
const cartEnded = (text: string, url: string) =>
  text.includes("status of 401") && new URL(url).pathname === "/api/cart";

/**
 * Arms the check, signs out with `signOutNow` (which must leave for "/"), goes Back and returns what
 * the restored page held. The listener is added now, after the page's own (it mounts with the
 * data), so on a restore it runs right after it, synchronously: it records that the browser did
 * restore the page and whether `shownSelector` was still in it once the page had handled the
 * restore, before anything is painted. (Chromium also fires `visibilitychange` on a restore, so the
 * sign-out watch would hide the data too, but only after a round trip to the server, while it shows.)
 */
async function backAfterSignOut(
  page: Page,
  shownSelector: string,
  signOutNow: () => Promise<void>,
): Promise<{ marker: () => Promise<string | null>; notRestored: () => string }> {
  await page.evaluate((selector) => {
    window.addEventListener("pageshow", (e) => {
      if (!e.persisted) return;
      const shown = document.querySelector(selector) !== null;
      sessionStorage.setItem("e2e-bfcache", shown ? "restored, data shown" : "restored, hidden");
    });
  }, shownSelector);
  // Why Chromium did not restore, if it did not (the assertions print it).
  const notRestored: string[] = [];
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Page.enable");
  cdp.on("Page.backForwardCacheNotUsed", (e) =>
    notRestored.push(...e.notRestoredExplanations.map((x) => x.reason)),
  );
  await signOutNow();
  await expect(page).toHaveURL(/\/$/);
  await page.goBack({ waitUntil: "commit" });
  // Read once the page has settled (a restore reloads it): the marker is in sessionStorage.
  return {
    marker: () => page.evaluate(() => sessionStorage.getItem("e2e-bfcache")),
    notRestored: () => notRestored.join(", "),
  };
}

test("Back to /account after Sign out shows the sign-in panel, never the last shopper's profile", async ({
  page,
  baseURL,
}) => {
  const errors = collectConsoleErrors(page, cartEnded);
  await newShopper(page, baseURL);
  await page.goto(ACCOUNT_ROUTES.profile);
  await expect(page.getByLabel(C.nameLabel)).toHaveValue("E2E Rx");
  const back = await backAfterSignOut(page, "#pf-name", () => signOut(page).click());
  await expect(page).toHaveURL(ACCOUNT_ROUTES.profile);
  await expect(page.getByRole("heading", { name: C.signedOutTitle })).toBeVisible();
  await expect(page.getByLabel(C.nameLabel)).toHaveCount(0);
  await expect(page.locator("#live")).not.toContainText("E2E Rx");
  expect(await back.marker(), `not restored: ${back.notRestored()}`).toBe("restored, hidden");
  expect(errors()).toEqual([]);
});

test("Back to an order page after Sign out shows the sign-in message, never the order (I1b)", async ({
  page,
  baseURL,
}) => {
  // The reloaded order page learns it is signed out from its order read's 401, as any signed-out
  // visit to an order page does: that URL's 401 is let through too.
  const errors = collectConsoleErrors(
    page,
    (text, url) =>
      cartEnded(text, url) ||
      (text.includes("status of 401") && new URL(url).pathname.startsWith("/api/orders/")),
  );
  const shopper = await newShopper(page, baseURL);
  const number = await placeCodOrder(page, shopper);
  await page.goto(ROUTES.order(number));
  await expect(page.locator(".box address")).toBeVisible();
  // The order page has no Sign out of its own: this is what the rail's button does (log out, then
  // a full load of "/"), from the order page.
  const back = await backAfterSignOut(page, ".box address", () =>
    page.evaluate(async () => {
      await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
      // In the browser, as the rail's button does (a full load, not a client navigation).
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/");
    }),
  );
  await expect(page).toHaveURL(ROUTES.order(number));
  await expect
    .poll(back.marker, { message: `not restored: ${back.notRestored()}` })
    .toMatch(/^restored/);
  await expect(page.getByText(ORDER_COPY.signIn)).toBeVisible();
  await expect(page.locator(".box address")).toHaveCount(0);
  await expect(page.getByText(number)).toHaveCount(0);
  expect(await back.marker(), `not restored: ${back.notRestored()}`).toBe("restored, hidden");
  expect(errors()).toEqual([]);
});
