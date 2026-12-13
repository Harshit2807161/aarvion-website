/**
 * lhci `collect.puppeteerScript`: gets the Vercel Deployment Protection bypass cookie for ONE
 * Preview host before Lighthouse runs on it (H14, ruling R18 and its follow-up).
 *
 * The secret is sent as headers on exactly one request: the first navigation to the Preview's
 * `/robots.txt` (plain text, so no pull-request script runs while the secret is in play). Every
 * request to another host is aborted, and later requests to the Preview carry no secret. Vercel
 * answers with `Set-Cookie: _vercel_jwt`, scoped to that host; Lighthouse then runs in the same
 * browser carrying only that cookie. The secret is never a query parameter (it would sit in the
 * URL and the request logs) and never `extraHeaders` (that would go to every request).
 *
 * LHCI_BYPASS_SECRET is set on the collect step only. Without it the script does nothing, so the
 * same config runs against a local `pnpm start`. It never logs, and its errors never include the
 * URL.
 *
 * @param {import('puppeteer-core').Browser} browser
 * @param {{ url: string }} context
 */
module.exports = async (browser, context) => {
  const secret = process.env.LHCI_BYPASS_SECRET;
  if (!secret) return;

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
