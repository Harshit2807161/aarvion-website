import { type Page, test } from "@playwright/test";
import { ACCOUNT_COPY as C } from "../src/components/account/account-copy";
import { ACCOUNT_ROUTES } from "../src/components/account/account-routes";
import { LOGIN_COPY } from "../src/components/auth/login-copy";
import { collectConsoleErrors } from "./helpers/console";
import { expect, newShopper } from "./helpers/checkout";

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

test("Back to /account after Sign out shows the sign-in panel, never the last shopper's profile", async ({
  page,
  baseURL,
}) => {
  // Notes, in the restored page, that the browser did restore it, and whether the profile was still
  // on it once the restore's `pageshow` had run: the moment the restored page is first painted.
  // Chromium also fires `visibilitychange` on a restore, so the sign-out watch would hide the profile
  // too, but only after a round trip to the server, while it shows.
  await page.addInitScript(() =>
    window.addEventListener("pageshow", (e) => {
      if (!e.persisted) return;
      setTimeout(() => {
        const shown = document.querySelector("#pf-name") !== null;
        sessionStorage.setItem("e2e-bfcache", shown ? "restored, profile shown" : "restored, hidden");
      });
    }),
  );
  // The cart may re-read itself on the restored page before the reload and get its 401 (it then
  // says "You've been signed out"): only that one URL's 401 is let through.
  const errors = collectConsoleErrors(
    page,
    (text, url) => text.includes("status of 401") && new URL(url).pathname === "/api/cart",
  );
  await newShopper(page, baseURL);
  await page.goto(ACCOUNT_ROUTES.profile);
  await expect(page.getByLabel(C.nameLabel)).toHaveValue("E2E Rx");
  await signOut(page).click();
  await expect(page).toHaveURL(/\/$/);

  await page.goBack({ waitUntil: "commit" });
  await expect(page).toHaveURL(ACCOUNT_ROUTES.profile);
  await expect(page.getByRole("heading", { name: C.signedOutTitle })).toBeVisible();
  await expect(page.getByLabel(C.nameLabel)).toHaveCount(0);
  await expect(page.locator("#live")).not.toContainText("E2E Rx");
  expect(await page.evaluate(() => sessionStorage.getItem("e2e-bfcache"))).toBe("restored, hidden");
  expect(errors()).toEqual([]);
});
