import { readFile } from "node:fs/promises";
import { type Page, test } from "@playwright/test";
import { ACCOUNT_COPY as C } from "../src/components/account/account-copy";
import { ACCOUNT_ROUTES, ACCOUNT_SECTIONS } from "../src/components/account/account-routes";
import { LOGIN_COPY } from "../src/components/auth/login-copy";
import { CHECKOUT_COPY } from "../src/components/checkout/checkout-copy";
import { RX_PAGE_COPY } from "../src/components/rx/rx-page-copy";
import { collectConsoleErrors } from "./helpers/console";
import { expect, newShopper, randomIp } from "./helpers/checkout";
import { readOutbox } from "./helpers/outbox";
import { samplePng, signInByApi, uploadRxFile } from "./helpers/rx-api";

/**
 * The account sections end to end against the built server (mock OTP, codes from /dev/outbox):
 * profile and sign-in channels, the address book, privacy, the private-page rules when the session
 * ends in another tab, and the rail. Each test signs a fresh address in through the API
 * (`newShopper`) with its own `x-real-ip`, so no limit, address book or consent is shared with
 * another spec. The copy comes from the source modules, so a reworded line changes both sides.
 */

test.describe.configure({ timeout: 90_000 });

const AD = CHECKOUT_COPY.address;
const rail = (page: Page) => page.getByRole("navigation", { name: C.rail });

/**
 * The one 401 a page may log here: the cart re-reads itself (`GET /api/cart`) when a tab whose
 * session ended elsewhere is shown again, and says "You've been signed out". The session endpoint
 * never answers 401, and a 401 from any other route is a real failure, so only that URL is let through.
 */
const isEndedSession = (text: string, url: string) =>
  /^Failed to load resource: the server responded with a status of 401 /.test(text) &&
  new URL(url).pathname === "/api/cart";

/** The newest 6-digit code sent to `to` after the first `after` messages (the outbox is oldest first). */
async function codeFor(page: Page, to: string, after = 0): Promise<string> {
  let code: string | undefined;
  await expect
    .poll(async () => {
      const messages = await readOutbox(page.request, to);
      if (messages.length <= after) return undefined;
      code = /\d{6}/.exec(messages.at(-1)!.payload.text ?? "")?.[0];
      return code;
    })
    .toMatch(/^\d{6}$/);
  return code!;
}

/**
 * Headless Chromium keeps every tab "visible" and focused, so `bringToFront` alone fires neither
 * `visibilitychange` nor `focus` (checked: the page's listeners see nothing). This sends the
 * events a browser sends when a tab is shown again, which is what the pages' sign-out watch hears:
 * both by default, or only one so that each listener is exercised on its own.
 */
const showAgain = (page: Page, ...events: ("visibilitychange" | "focus")[]) =>
  page.evaluate(
    (names) => {
      for (const name of names) {
        (name === "focus" ? window : document).dispatchEvent(new Event(name));
      }
    },
    events.length > 0 ? events : (["visibilitychange", "focus"] as const),
  );

/** Sign out under the account rail (the button sits once in the rail's column). */
const signOut = (page: Page) =>
  page.locator(".acct-side").getByRole("button", { name: LOGIN_COPY.signOut });

const freshMobile = () =>
  `9${String(Date.now()).slice(-6)}${100 + Math.floor(Math.random() * 900)}`;

test("the profile: a new name survives a reload, a phone is verified, and it signs in again", async ({
  page,
  baseURL,
}) => {
  const errors = collectConsoleErrors(page);
  const shopper = await newShopper(page, baseURL);
  await page.goto(ACCOUNT_ROUTES.profile);

  // Change the name, reload, and see it.
  const name = page.getByLabel(C.nameLabel);
  await expect(name).toHaveValue("E2E Rx");
  await name.fill("Asha Rao Verma");
  await page.getByRole("button", { name: C.saveChanges }).click();
  await expect(page.locator(".toast").getByText(C.saved)).toBeVisible();
  await page.reload();
  await expect(page.getByLabel(C.nameLabel)).toHaveValue("Asha Rao Verma");

  // Add a phone with the code from the outbox: the row says Verified.
  const mobile = page.locator('[data-channel="mobile"]');
  await expect(mobile.getByText(C.notAdded)).toBeVisible();
  const number = freshMobile();
  await mobile.getByRole("button", { name: C.addMobile }).click();
  await mobile.getByLabel(C.newMobileLabel).fill(number);
  await mobile.getByRole("button", { name: LOGIN_COPY.send }).click();
  await mobile.getByLabel(new RegExp(`^${C.codeSentTo}`)).fill(await codeFor(page, `+91${number}`));
  await expect(mobile.getByText(C.verified)).toBeVisible();
  await expect(page.locator(".toast").getByText(C.toastMobileAdded)).toBeVisible();

  // Sign out from the rail: the home page, and the session is gone.
  await signOut(page).click();
  await expect(page).toHaveURL(/\/$/);
  expect((await page.request.get("/api/auth/me")).status()).toBe(401);

  // Sign in with the phone: the same name on /account.
  const before = (await readOutbox(page.request, `+91${number}`)).length;
  await page.goto("/login");
  await page.getByLabel(LOGIN_COPY.mobileLabel).fill(number);
  await page.getByRole("button", { name: LOGIN_COPY.send }).click();
  await page.getByLabel("6-digit code").fill(await codeFor(page, `+91${number}`, before));
  await page.waitForURL("/");
  await page.goto(ACCOUNT_ROUTES.profile);
  await expect(page.getByLabel(C.nameLabel)).toHaveValue("Asha Rao Verma");
  await expect(page.locator('[data-channel="email"]').getByText(shopper.email)).toBeVisible();
  expect(errors()).toEqual([]);
});

test("the address book: add two, edit, change the default, remove and undo", async ({
  page,
  baseURL,
}) => {
  const errors = collectConsoleErrors(page);
  await newShopper(page, baseURL);
  await page.goto(ACCOUNT_ROUTES.addresses);
  await expect(page.getByText(C.noAddresses)).toBeVisible();

  const form = page.locator("form#co-form");
  async function add(name: string, line1: string, asDefault: boolean) {
    await page.getByRole("button", { name: C.addAddress }).click();
    await expect(page.getByRole("heading", { name: C.addressNew })).toBeFocused();
    await form.getByLabel(AD.label.name).fill(name);
    await form.getByLabel(AD.label.mobile).fill("9876543210");
    await form.getByLabel(AD.label.line1).fill(line1);
    await form.getByLabel(AD.label.line2).fill("Karol Bagh");
    await form.getByLabel(AD.label.pincode).fill("110005");
    await form.getByLabel(AD.label.city).fill("New Delhi");
    await form.getByLabel(AD.label.state).selectOption("Delhi");
    if (asDefault) await form.getByLabel(AD.label.makeDefault).check();
    await form.getByRole("button", { name: C.saveAddress }).click();
    await expect(page.locator(".toast").getByText(C.addressSaved)).toBeVisible();
    await expect(form).toHaveCount(0);
  }
  const cards = page.locator("ul.cards > li");
  const card = (name: string) => cards.filter({ hasText: name });
  const defaults = page.locator("ul.cards .tag--ok", { hasText: C.defaultTag });

  // The second one is the default.
  await add("Asha Rao", "12 Lake View Apartments", false);
  await add("Ravi Menon", "4 Ridge Road", true);
  await expect(cards).toHaveCount(2);
  await expect(card("Ravi Menon").locator(".tag--ok")).toHaveText(C.defaultTag);
  await expect(defaults).toHaveCount(1);

  // Edit the first: the form starts from the saved address.
  await card("Asha Rao").getByRole("button", { name: C.edit }).click();
  await expect(page.getByRole("heading", { name: C.addressEdit })).toBeFocused();
  await expect(form.getByLabel(AD.label.line1)).toHaveValue("12 Lake View Apartments");
  await form.getByLabel(AD.label.line1).fill("14 Lake View Apartments");
  await form.getByRole("button", { name: C.saveAddress }).click();
  await expect(page.locator(".toast").getByText(C.addressUpdated)).toBeVisible();
  await expect(card("Asha Rao")).toContainText("14 Lake View Apartments");

  // Set it as the default: the tag moves, and there is still exactly one.
  await card("Asha Rao").getByRole("button", { name: C.setDefault }).click();
  await expect(card("Asha Rao").locator(".tag--ok")).toHaveText(C.defaultTag);
  await expect(card("Ravi Menon").locator(".tag--ok")).toHaveCount(0);
  await expect(defaults).toHaveCount(1);

  // Remove the other, then Undo: two cards, one Default.
  await card("Ravi Menon").getByRole("button", { name: C.remove }).click();
  await expect(cards).toHaveCount(1);
  const removed = page.locator(".toast", { hasText: C.addressRemoved });
  await expect(removed).toBeVisible();
  await removed.getByRole("button", { name: C.undo }).click();
  await expect(cards).toHaveCount(2);
  await expect(card("Ravi Menon")).toBeVisible();
  await expect(defaults).toHaveCount(1);
  await expect(card("Asha Rao").locator(".tag--ok")).toHaveText(C.defaultTag);
  expect(errors()).toEqual([]);
});

test("privacy: the marketing switch persists, the data downloads, deletion is requested", async ({
  page,
  baseURL,
}) => {
  const errors = collectConsoleErrors(page);
  await newShopper(page, baseURL);
  await page.goto(ACCOUNT_ROUTES.privacy);

  // Marketing on, and still on after a reload.
  const news = page.getByRole("switch", { name: C.newsLabel });
  await expect(news).toHaveAttribute("aria-checked", "false");
  await news.click();
  await expect(news).toHaveAttribute("aria-checked", "true");
  await expect(page.locator(".toast").getByText(C.newsOn)).toBeVisible();
  await page.reload();
  await expect(page.getByRole("switch", { name: C.newsLabel })).toHaveAttribute(
    "aria-checked",
    "true",
  );

  // Download a copy: a real file with the export's format.
  const saved = page.waitForEvent("download");
  await page.getByRole("button", { name: C.exportButton }).click();
  const download = await saved;
  expect(download.suggestedFilename()).toMatch(/^aarvion-data-\d{4}-\d{2}-\d{2}\.json$/);
  const file = await download.path();
  expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ format: "aarvion-export-v1" });

  const statusHead = C.deleteStatus("\u0000").split("\u0000")[0]!;
  // Request deletion and confirm: the open request shows, and the button is gone.
  await page.getByRole("button", { name: C.deleteButton }).click();
  const dialog = page.getByRole("dialog", { name: C.deleteDialogTitle });
  await expect(dialog.getByText(C.deleteDialogBody)).toBeVisible();
  await dialog.getByRole("button", { name: C.deleteGo }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(statusHead)).toBeFocused();
  await expect(page.getByRole("button", { name: C.deleteButton })).toHaveCount(0);
  // A reload reads it from the server.
  await page.reload();
  await expect(page.getByText(statusHead)).toBeVisible();
  expect(errors()).toEqual([]);
});

test("a sign-out in another tab empties a private page that is shown again (Review Focus 4)", async ({
  page,
  context,
  baseURL,
}) => {
  const errors = collectConsoleErrors(page, isEndedSession);
  const shopper = await newShopper(page, baseURL);
  await uploadRxFile(page.request, shopper.origin, shopper.ip, await samplePng());

  // Page A shows the prescription of "Asha Rao".
  const a = page;
  await a.goto(ACCOUNT_ROUTES.prescriptions);
  await expect(a.getByText("Asha Rao")).toBeVisible();

  // Page B, in the same browser context, signs out.
  const b = await context.newPage();
  await b.goto(ACCOUNT_ROUTES.profile);
  await signOut(b).click();
  await expect(b).toHaveURL(/\/$/);

  // Back on A: the name is gone and the sign-in panel shows.
  await a.bringToFront();
  await showAgain(a);
  await expect(a.getByRole("heading", { name: RX_PAGE_COPY.signInTitle })).toBeVisible();
  await expect(a.getByText("Asha Rao")).toHaveCount(0);
  expect(errors()).toEqual([]);
});

// Each case shows the tab again with a different event, so the page's `visibilitychange` and its
// `focus` listener are each the only thing that can have noticed the session ended.
const ENDINGS = [
  { how: "signs out", event: "visibilitychange" },
  { how: "another shopper signs in", event: "focus" },
] as const;

for (const { how, event } of ENDINGS) {
  test(`${how} in another tab: the profile and its toast leave a page that is shown again`, async ({
    page,
    context,
    baseURL,
  }) => {
    // The toast lasts 4.6 s on its own. With the clock paused before Save, the only thing that can
    // take it away (and clear the live region) before the clock runs again is the page's own
    // `dismissToast()` and `clearAnnouncement()` on the sign-out. The clock belongs to the context,
    // so the `other` page below runs on the same paused clock (nothing there waits on a timer).
    await page.clock.install();
    const errors = collectConsoleErrors(page, isEndedSession);
    const shopper = await newShopper(page, baseURL);
    await page.goto(ACCOUNT_ROUTES.profile);
    await page.getByLabel(C.nameLabel).fill("Meera Kulkarni");
    // Paused before Save, so the toast's 4.6 s never starts running on its own (P11 N2).
    await page.clock.pauseAt(new Date(Date.now() + 1_000));
    await page.getByRole("button", { name: C.saveChanges }).click();
    const saved = page.locator(".toast").getByText(C.saved);
    await expect(saved).toBeVisible();
    // The live region writes 50 ms after it is asked to (live-region.tsx): run just that much.
    await page.clock.runFor(100);
    await expect(page.locator("#live")).toContainText(C.saved);

    const other = await context.newPage();
    await other.goto(ACCOUNT_ROUTES.addresses);
    if (how === "signs out") {
      await signOut(other).click();
      await expect(other).toHaveURL(/\/$/);
    } else {
      // The same cookie jar, so this replaces the first shopper's session with a new shopper's.
      await signInByApi(other.request, shopper.origin, randomIp());
    }

    // Still there, right before the tab is shown again.
    await expect(saved).toBeVisible();
    await expect(page.locator("#live")).toContainText(C.saved);
    await page.bringToFront();
    await showAgain(page, event);
    await expect(page.getByRole("heading", { name: C.signedOutTitle })).toBeVisible();
    await expect(page.getByLabel(C.nameLabel)).toHaveCount(0);
    await expect(page.getByText("Meera Kulkarni")).toHaveCount(0);
    await expect(page.locator("#live")).not.toContainText(C.saved, { timeout: 2_000 });
    // Let the leave animation (0.24 s) finish: 1 s is far short of the 4.6 s the toast would
    // otherwise stay, and about 3.6 s of that are left on its timer.
    await page.clock.runFor(1_000);
    await expect(saved).toHaveCount(0, { timeout: 2_000 });
    expect(errors()).toEqual([]);
  });
}

test("every rail link opens its section, marks itself current, and Back returns", async ({
  page,
  baseURL,
}) => {
  const errors = collectConsoleErrors(page);
  await newShopper(page, baseURL);
  await page.goto(ACCOUNT_ROUTES.profile);

  const current = (section: (typeof ACCOUNT_SECTIONS)[number]) =>
    rail(page).getByRole("link", { name: C[section] });
  const expectOnly = async (section: (typeof ACCOUNT_SECTIONS)[number]) => {
    await expect(page).toHaveURL(new RegExp(`${ACCOUNT_ROUTES[section]}$`));
    await expect(current(section)).toHaveAttribute("aria-current", "page");
    await expect(rail(page).locator('[aria-current="page"]')).toHaveCount(1);
  };

  await expectOnly("profile");
  for (const section of ACCOUNT_SECTIONS.filter((s) => s !== "profile")) {
    await current(section).click();
    await expectOnly(section);
    await page.goBack();
    await expectOnly("profile");
  }

  // Walk the whole rail, then Back through it: each step returns to the section before.
  for (const section of ACCOUNT_SECTIONS.filter((s) => s !== "profile")) {
    await current(section).click();
    await expectOnly(section);
  }
  for (const section of [...ACCOUNT_SECTIONS.filter((s) => s !== "profile")].reverse().slice(1)) {
    await page.goBack();
    await expectOnly(section);
  }
  await page.goBack();
  await expectOnly("profile");
  expect(errors()).toEqual([]);
});
