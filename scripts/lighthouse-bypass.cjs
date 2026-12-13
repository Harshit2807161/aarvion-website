/**
 * lhci `collect.puppeteerScript`: gets the Vercel Deployment Protection bypass cookie for ONE
 * Preview host, before Lighthouse runs on it (ruling R18 and its follow-up).
 *
 * The secret goes on a single navigation to the Preview itself; Vercel answers with a redirect and
 * `Set-Cookie: _vercel_jwt`, scoped to that host. Lighthouse then runs in the same browser and
 * carries only the cookie. Never send the secret as a header on every request (`extraHeaders`):
 * that would also reach fonts, Razorpay and every other third-party request the page makes.
 *
 * The secret is read from LH_BYPASS_SECRET (set on the collect step only). Without it the script
 * does nothing, so the same config runs against a local `pnpm start`. It never logs, and its
 * errors never include the URL, because the URL carries the secret.
 *
 * @param {import('puppeteer-core').Browser} browser
 * @param {{ url: string }} context
 */
module.exports = async (browser, context) => {
  const secret = process.env.LH_BYPASS_SECRET;
  if (!secret) return;

  const target = new URL(context.url);
  target.searchParams.set("x-vercel-protection-bypass", secret);
  target.searchParams.set("x-vercel-set-bypass-cookie", "samesitenone");

  const page = await browser.newPage();
  try {
    await page.goto(target.href, { waitUntil: "load", timeout: 60_000 });
    const cookies = await page.cookies(context.url);
    if (!cookies.some((c) => c.name === "_vercel_jwt")) {
      throw new Error("The Preview did not set the Vercel bypass cookie");
    }
  } catch {
    throw new Error("Could not get the Vercel bypass cookie for the Preview (see ci.md)");
  } finally {
    await page.close();
  }
};
