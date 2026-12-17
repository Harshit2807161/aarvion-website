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
  // The cart may re-read itself on the restored page before the reload and get its 401 (it then
  // says "You've been signed out"): only that one URL's 401 is let through.
  const errors = collectConsoleErrors(
    page,
    (text, url) => text.includes("status of 401") && new URL(url).pathname === "/api/cart",
  );
  await newShopper(page, baseURL);
  await page.goto(ACCOUNT_ROUTES.profile);
  await expect(page.getByLabel(C.nameLabel)).toHaveValue("E2E Rx");
  // Added now, after the page's own listener (it mounts with the profile), so on a restore this runs
  // right after it, synchronously: it records that the browser did restore the page and whether the
  // profile was still in it once the page had handled the restore, before anything is painted.
  // (Chromium also fires `visibilitychange` on a restore, so the sign-out watch would hide the
  // profile too, but only after a round trip to the server, while it shows.)
  await page.evaluate(() =>
    window.addEventListener("pageshow", (e) => {
      if (!e.persisted) return;
      const shown = document.querySelector("#pf-name") !== null;
      sessionStorage.setItem("e2e-bfcache", shown ? "restored, profile shown" : "restored, hidden");
    }),
  );
  // Why Chromium did not restore, if it did not (the assertion below prints it).
  const notRestored: string[] = [];
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Page.enable");
  cdp.on("Page.backForwardCacheNotUsed", (e) =>
    notRestored.push(...e.notRestoredExplanations.map((x) => x.reason)),
  );
  await signOut(page).click();
  await expect(page).toHaveURL(/\/$/);

  await page.goBack({ waitUntil: "commit" });
  await expect(page).toHaveURL(ACCOUNT_ROUTES.profile);
  await expect(page.getByRole("heading", { name: C.signedOutTitle })).toBeVisible();
  await expect(page.getByLabel(C.nameLabel)).toHaveCount(0);
  await expect(page.locator("#live")).not.toContainText("E2E Rx");
  expect(
    await page.evaluate(() => sessionStorage.getItem("e2e-bfcache")),
    `not restored from the back/forward cache: ${notRestored.join(", ")}`,
  ).toBe("restored, hidden");
  expect(errors()).toEqual([]);
});
