import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type APIRequestContext,
  type Request,
  type Frame,
  type Page,
} from "@playwright/test";
import { MongoClient, ObjectId } from "mongodb";
import { pdf } from "../tests/helpers/rx-fixtures";
import { collectConsoleErrors } from "./helpers/console";
import { signInByApi, uploadRxFile } from "./helpers/rx-api";
import { ccittPdf, hostilePdf } from "./helpers/viewer-pdfs";
import { e2eDbName } from "./helpers/db";

/**
 * Review Focus 2 (Task D16, pointed at the real page by D17): a hostile PDF reaches a pharmacist's
 * browser. The PDFs below are put straight into the file store (the upload check would refuse the
 * first), then opened on the real review page, `/admin/prescriptions/<id>`: `RxViewer` fetches the
 * staff route's bytes and posts them to `<iframe sandbox="allow-scripts"
 * src="/admin-viewer/pdf.html">`, under the real admin page's CSP (`frame-src 'self'`). Nothing
 * here plays the parent's half of the protocol any more; `rx-viewer.test.tsx` pins that half in
 * the component and this spec pins what the browser lets the frame do.
 */
const URI =
  process.env.MONGODB_URI ?? "mongodb://localhost:27017/?replicaSet=rs0&directConnection=true";
const DB = e2eDbName();
const FILES = path.resolve(process.cwd(), ".data/e2e-files"); // playwright.config.ts FILE_STORE_LOCAL_DIR

/** The viewer ruling's CSP for the frame, verbatim (docs/decisions/rulings.md, Phase D plan). */
const FRAME_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src blob: data:; font-src 'self' data:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";

const ROOT_CONFUSION = readFileSync(
  path.resolve(process.cwd(), "tests/fixtures/rx/viewer-root-confusion.pdf"),
);

/**
 * A pharmacist signed in on `page`, and one Rx per file whose stored bytes are `files[i]`. The
 * customer who owns them signs up through `customer` (its own cookie jar); the pharmacist is a
 * user document inserted with the staff role, then signed in by OTP like any returning user
 * (a promoted customer's session would be the wrong kind, and a second code for one address is
 * rate limited).
 */
type Fixture = { bytes: Buffer; pages: number };

async function seed(
  page: Page,
  customer: APIRequestContext,
  baseURL: string,
  files: Fixture[],
): Promise<string[]> {
  const origin = new URL(baseURL).origin;
  const ip = () => `198.51.100.${1 + Math.floor(Math.random() * 254)}`;
  await signInByApi(customer, origin, ip());
  const client = new MongoClient(URI, { serverSelectionTimeoutMS: 5_000 });
  const ids: string[] = [];
  const email = `e2e-pharmacist-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
  try {
    const db = client.db(DB);
    for (const { bytes, pages } of files) {
      // A harmless PDF of the same page count through the real upload, then its stored bytes are swapped.
      const rx = await uploadRxFile(customer, origin, ip(), Buffer.from(pdf({ pages })));
      const doc = await db
        .collection<{ file: { key: string } }>("prescriptions")
        .findOne({ _id: new ObjectId(rx.id) });
      await writeFile(path.join(FILES, doc!.file.key), bytes);
      ids.push(rx.id);
    }
    const now = new Date();
    await db.collection("users").insertOne({
      email,
      emailVerifiedAt: now,
      name: "E2E Pharmacist",
      role: "pharmacist",
      staff: { displayName: "E2E Pharmacist", pharmacistRegNo: "MH-12345" },
      createdAt: now,
      updatedAt: now,
      lastLoginAt: now,
    });
  } finally {
    await client.close();
  }
  await signInByApi(page.request, origin, ip(), email);
  return ids;
}

/**
 * WebKit refuses the Secure `__Host-` session cookie on http://localhost, so no staff session can
 * exist there. The real review page is still served (and still runs under its real CSP); only the
 * three staff API answers it needs are given at the network edge, with the same bytes the store
 * would send.
 */
async function mockStaffApi(page: Page, files: Fixture[]): Promise<string[]> {
  const ids = files.map((_, i) => `${"a".repeat(23)}${i}`);
  await page.route("**/api/admin/me", (r) =>
    r.fulfill({
      json: {
        id: "u1",
        displayName: "E2E Pharmacist",
        role: "pharmacist",
        caps: ["dashboard.read", "rx.read", "rx.file", "rx.decide"],
        idleMs: 1_800_000,
      },
    }),
  );
  for (const [i, id] of ids.entries()) {
    await page.route(`**/api/admin/prescriptions/${id}`, (r) =>
      r.fulfill({
        json: {
          id,
          patientName: "Asha Rao",
          kind: "pdf",
          pages: files[i]!.pages,
          uploadedAt: new Date().toISOString(),
          status: "pending",
          review: null,
          rxDateDay: null,
          validUntilDay: null,
          expired: false,
          orders: [],
        },
      }),
    );
    await page.route(`**/api/admin/prescriptions/${id}/file`, (r) =>
      r.fulfill({ status: 200, contentType: "application/pdf", body: files[i]!.bytes }),
    );
  }
  return ids;
}

const viewerFrame = (page: Page): Frame =>
  page.frames().find((f) => f.url().endsWith("/admin-viewer/pdf.html"))!;

test("hostile PDFs render in the review page's frame and nothing escapes it", async ({
  page,
  request,
  baseURL,
  browserName,
}) => {
  test.setTimeout(180_000);
  const files: Fixture[] = [
    { bytes: hostilePdf(3), pages: 3 },
    { bytes: ccittPdf(), pages: 1 },
    { bytes: ROOT_CONFUSION, pages: 1 },
  ];
  const staff = browserName !== "webkit";
  const ids = staff ? await seed(page, request, baseURL!, files) : await mockStaffApi(page, files);
  // Every frame starts far below the first screen, where a browser withholds animation frames from
  // it: the render must not depend on being looked at.
  // (A constructed stylesheet: the admin CSP's `style-src 'self'` refuses any inline <style> element.)
  await page.addInitScript(() => {
    const sheet = new CSSStyleSheet();
    sheet.insertRule('iframe[title="Prescription file"] { margin-top: 3000px }');
    document.adoptedStyleSheets = [sheet];
  });
  const errors = collectConsoleErrors(page);

  const popups: string[] = [];
  page.on("popup", (p) => popups.push(p.url()));
  const dialogs: string[] = [];
  page.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });
  let frameCsp: string | undefined;
  page.on("response", (r) => {
    if (r.url().endsWith("/admin-viewer/pdf.html"))
      frameCsp = r.headers()["content-security-policy"];
  });

  type Pixels = { blue: number; red: number; black: number };
  const pixels = (frame: Frame) =>
    frame.evaluate(() =>
      [...document.querySelectorAll("canvas")].map((c) => {
        const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
        const n = { blue: 0, red: 0, black: 0 };
        for (let i = 0; i < d.length; i += 4) {
          const [r, g, b] = [d[i]!, d[i + 1]!, d[i + 2]!];
          if (b > 200 && r < 60 && g < 60) n.blue++;
          else if (r > 200 && g < 60 && b < 60) n.red++;
          else if (r < 40 && g < 40 && b < 40) n.black++;
        }
        return n;
      }),
    ) as Promise<Pixels[]>;

  const origin = new URL(baseURL!).origin;
  const ours = (u: string) => {
    const url = new URL(u);
    return url.origin === origin && url.pathname.startsWith("/admin-viewer/");
  };
  const viewerFrameEl = page.locator('iframe[title="Prescription file"]');
  for (const [i, [name, expectedPages]] of (
    [
      ["hostile", 3],
      ["ccitt", 1],
      ["confusion", null],
    ] as const
  ).entries()) {
    // Every request of the page, in any frame, from the first navigation on.
    const requests: string[] = [];
    const frameRequests: string[] = [];
    const onRequest = (r: Request) => {
      requests.push(r.url());
      if (r.frame() !== page.mainFrame()) frameRequests.push(r.url());
    };
    page.on("request", onRequest);
    await page.goto(`/admin/prescriptions/${ids[i]}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const url = page.url();

    // The viewer says "Loading the prescription…" while it fetches the file (the heading and the
    // viewer mount together), then "Drawing the pages…" until the frame reports that it drew
    // them; a frame that failed puts an alert there instead.
    await expect(page.getByText("Loading the prescription…")).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByText("Drawing the pages…")).toHaveCount(0, { timeout: 90_000 });
    const failed = await page.getByText("This file could not be shown.").count();
    const frame = viewerFrame(page);
    if (failed === 0) {
      // The real frame's sandbox is exactly "allow-scripts": never allow-same-origin, popups, forms.
      await expect(viewerFrameEl).toHaveAttribute("sandbox", "allow-scripts");
      await expect(viewerFrameEl).toHaveAttribute("referrerpolicy", "no-referrer");
      expect(await viewerFrameEl.evaluate((el) => (el as HTMLIFrameElement).sandbox.length)).toBe(
        1,
      );
      // It drew while below the fold (the init script above), so no animation frame was ever
      // given to it by the browser.
      expect((await viewerFrameEl.boundingBox())!.y).toBeGreaterThan(page.viewportSize()!.height);
    }
    if (expectedPages !== null) {
      expect(failed).toBe(0);
      await expect(frame.locator("canvas")).toHaveCount(expectedPages);
      await expect(page.getByText(/^Showing the first/)).toHaveCount(0);
    } else if (failed === 0) {
      // The documented residual: whatever pdf.js makes of it, the frame answers and stays inert.
      expect(await frame.locator("canvas").count()).toBeGreaterThan(0);
    }

    // From here the page is idle: nothing but viewer assets may be asked for while we click.
    const idleFrom = requests.length;
    if (name === "hostile") {
      // Content and an annotation's appearance are both drawn, on every page...
      for (const p of await pixels(frame)) {
        expect(p.blue).toBeGreaterThan(500);
        expect(p.red).toBeGreaterThan(200);
      }
      // ...and a click through the link, launch and button annotations goes nowhere. No
      // annotation layer was ever built: nothing in the frame can be a link or a control.
      expect(await frame.locator("a, section, input, button, form, select, textarea").count()).toBe(
        0,
      );
      // Scroll the frame into view and click inside the part of the canvas that shows (real mouse
      // clicks at page coordinates: a locator click waits on scrolling into a frame that WebKit
      // never finishes scrolling to). Each annotation covers the whole page.
      await viewerFrameEl.scrollIntoViewIfNeeded();
      const canvas = frame.locator("canvas").first();
      const box = (await canvas.boundingBox())!;
      const host = (await viewerFrameEl.boundingBox())!;
      const view = page.viewportSize()!;
      const x0 = Math.max(box.x, host.x, 0);
      const y0 = Math.max(box.y, host.y, 0);
      const x1 = Math.min(box.x + box.width, host.x + host.width, view.width);
      const y1 = Math.min(box.y + box.height, host.y + host.height, view.height);
      expect(x1 - x0).toBeGreaterThan(50);
      expect(y1 - y0).toBeGreaterThan(50);
      for (const [fx, fy] of [
        [0.5, 0.5],
        [0.9, 0.9],
      ] as const)
        await page.mouse.click(x0 + (x1 - x0) * fx, y0 + (y1 - y0) * fy);
      await page.waitForTimeout(500);
    }
    if (name === "ccitt") {
      // The black image is drawn: a blank page here means the image decoder failed silently.
      expect((await pixels(frame))[0]!.black).toBeGreaterThan(5000);
    }
    page.off("request", onRequest);

    // Only our own viewer assets from the frame (pdf.html, viewer, pdf.js, decoders, fonts)...
    expect(frameRequests.length).toBeGreaterThan(3);
    expect(frameRequests.filter((u) => !ours(u))).toEqual([]);
    // ...nothing at all left the app's own origin, from either side...
    expect(requests.filter((u) => new URL(u).origin !== origin)).toEqual([]);
    expect(requests.some((u) => u.includes("evil.test"))).toBe(false);
    // ...and once the pages were drawn the parent was quiet too, through the clicks.
    expect(requests.slice(idleFrom).filter((u) => !ours(u))).toEqual([]);
    expect(page.url()).toBe(url);

    // Opaque origin: no cookies, no reach into the parent.
    if (failed === 0) {
      await expect(frame.evaluate(() => document.cookie)).rejects.toThrow();
      await expect(frame.evaluate(() => window.parent.document)).rejects.toThrow();
    }
  }

  expect(popups).toEqual([]);
  expect(dialogs).toEqual([]);
  expect(frameCsp).toBe(FRAME_CSP);
  expect(errors().filter((e) => /Content Security Policy|Refused to/i.test(e))).toEqual([]);
});

test("the frame document is served with the ruling's headers", async ({ request }) => {
  const res = await request.get("/admin-viewer/pdf.html");
  expect(res.status()).toBe(200);
  const h = res.headers();
  expect(h["content-security-policy"]).toBe(FRAME_CSP);
  expect(h["access-control-allow-origin"]).toBe("*");
  expect(h["cross-origin-resource-policy"]).toBe("cross-origin");
  expect(h["x-content-type-options"]).toBe("nosniff");
  expect(h["x-frame-options"]).toBe("SAMEORIGIN");
  const worker = await request.get("/admin-viewer/pdfjs/pdf.worker.min.mjs");
  expect(worker.status()).toBe(200);
  expect(worker.headers()["access-control-allow-origin"]).toBe("*");
});
