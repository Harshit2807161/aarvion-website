/**
 * lhci `collect.puppeteerScript`: gets the Vercel Deployment Protection bypass cookie for ONE
 * Preview host before Lighthouse runs (H14, ruling R18 and its follow-ups).
 *
 * - The secret is NOT in this process's environment, so Chrome does not inherit it. It is read
 *   once from the 0600 file named by LHCI_BYPASS_SECRET_FILE, and the file is deleted right away.
 * - It is sent as headers on exactly one request: the first navigation to the Preview's
 *   `/robots.txt` (plain text, so no pull-request script runs while the secret is in play). Every
 *   request to another host is aborted; later requests carry no secret. Never a query parameter,
 *   never `extraHeaders`.
 * - Vercel answers with `_vercel_jwt`, a cookie for that host only. lhci keeps one browser for
 *   every URL, so the cookie is fetched on the first call and the later calls return at once.
 *
 * Without the file (a local run) the script does nothing. It never logs, and its errors never
 * include the URL.
 *
 * @param {import('puppeteer-core').Browser} browser
 * @param {{ url: string }} context
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("node:fs");

let done = false;

module.exports = async (browser, context) => {
  const file = process.env.LHCI_BYPASS_SECRET_FILE;
  if (!file || done) return;

  let secret;
  try {
    secret = fs.readFileSync(file, "utf8").trim();
  } catch {
    throw new Error("Could not read the Lighthouse bypass secret file");
  } finally {
    fs.rmSync(file, { force: true });
  }
  if (!secret) throw new Error("The Lighthouse bypass secret file is empty");
  done = true;

  const origin = new URL(context.url).origin;
  const page = await browser.newPage();
  try {
    let sent = false;
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      if (new URL(request.url()).origin !== origin) {
        void request.abort();
        return;
      }
      if (!sent) {
        sent = true;
        void request.continue({
          headers: {
            ...request.headers(),
            "x-vercel-protection-bypass": secret,
            "x-vercel-set-bypass-cookie": "true",
          },
        });
        return;
      }
      void request.continue();
    });
    await page.goto(`${origin}/robots.txt`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    const cookies = await page.cookies(origin);
    if (!cookies.some((c) => c.name === "_vercel_jwt")) throw new Error("no cookie");
  } catch {
    throw new Error("Could not get the Vercel bypass cookie for the Preview (see docs/dev/ci.md)");
  } finally {
    await page.close();
  }
};
