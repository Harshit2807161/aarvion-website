import { expect, test } from "@playwright/test";
import { PENDING_ROUTES } from "../src/config/routes";
import { START_PAGES } from "./helpers/pages";

/**
 * Site-wide link check. Starting from each page below, every same-origin `a[href]` (hash
 * stripped, deduped) must return 200, except a path in PENDING_ROUTES (less BUILT_PENDING), which must still 404.
 * Add pages to START_PAGES (e2e/helpers/pages.ts).
 */

/**
 * Built but not launched: the page exists (so it answers 200) while its entry stays in
 * PENDING_ROUTES, until the task that completes it removes the entry and adds the page to
 * START_PAGES. `/checkout` is the shell of O14 to O16; O17 deletes it here and from PENDING_ROUTES.
 */
const BUILT_PENDING = new Set<string>(["/checkout"]);
const pending = new Set<string>(PENDING_ROUTES.filter((p) => !BUILT_PENDING.has(p)));

for (const start of START_PAGES) {
  test(`links on ${start} resolve`, async ({ page, request }) => {
    const first = await page.goto(start);
    // A start page owned by a sibling PR that has not landed yet would 404 here; say so clearly.
    expect(first?.status(), `${start} must exist`).toBe(200);

    const hrefs = await page.$$eval("a[href]", (as) =>
      as.map((a) => (a as HTMLAnchorElement).href),
    );
    const paths = new Set<string>();
    for (const href of hrefs) {
      const url = new URL(href);
      if (url.origin !== new URL(page.url()).origin) continue;
      paths.add(url.pathname + url.search);
    }
    expect(paths.size, "page has same-origin links").toBeGreaterThan(0);

    for (const path of paths) {
      const res = await request.get(path);
      const expected = pending.has(new URL(path, "http://x").pathname) ? 404 : 200;
      expect(res.status(), `${start} links to ${path}`).toBe(expected);
    }
  });
}
