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

/**
 * Review Focus 2 (Task D16): a hostile PDF reaches a pharmacist's browser. The PDFs below are put
 * straight into the file store (the upload check would refuse the first), then opened the way
 * `RxViewer` opens them: the staff route's bytes, posted to `<iframe sandbox="allow-scripts"
 * src="/admin-viewer/pdf.html">`, under the real admin page's CSP (`frame-src 'self'`). The page
 * that hosts `RxViewer` is D17's; until it lands this spec plays the parent's half of the protocol
 * (fetch, create the frame, post the bytes once, listen to its own frame only), and
 * `rx-viewer.test.tsx` pins that same half in the component.
 */
const URI =
  process.env.MONGODB_URI ?? "mongodb://localhost:27017/?replicaSet=rs0&directConnection=true";
const DB = "aarvion_e2e";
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
async function seed(
  page: Page,
  customer: APIRequestContext,
  baseURL: string,
  files: Uint8Array[],
): Promise<string[]> {
  const origin = new URL(baseURL).origin;
  const ip = () => `198.51.100.${1 + Math.floor(Math.random() * 254)}`;
  await signInByApi(customer, origin, ip());
  const client = new MongoClient(URI, { serverSelectionTimeoutMS: 5_000 });
  const ids: string[] = [];
  const email = `e2e-pharmacist-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
  try {
    const db = client.db(DB);
    for (const [i, bytes] of files.entries()) {
      // A harmless, distinct PDF through the real upload, then its stored bytes are swapped.
      const rx = await uploadRxFile(customer, origin, ip(), Buffer.from(pdf({ pages: i + 1 })));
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

/** The staff route's bytes, held in the page as RxViewer holds them. */
const loadBytes = (page: Page, rxId: string) =>
  page.evaluate(async (id) => {
    const res = await fetch(`/api/admin/prescriptions/${id}/file`, { credentials: "same-origin" });
    (window as unknown as { __rx: ArrayBuffer }).__rx = await res.arrayBuffer();
    return res.status;
  }, rxId);

/** What RxViewer does next: frame, post the bytes once on load, hear only that frame. */
const renderInFrame = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<{ type: string; pages?: number }>((resolve) => {
        const w = window as unknown as { __rx: ArrayBuffer };
        const frame = document.createElement("iframe");
        frame.setAttribute("sandbox", "allow-scripts");
        frame.setAttribute("referrerpolicy", "no-referrer");
        frame.title = "Prescription file";
        // Far below the first screen, where a browser withholds animation frames from the frame.
        frame.style.cssText = "position:absolute;top:3000px;left:0;width:800px;height:600px";
        frame.src = "/admin-viewer/pdf.html";
        window.addEventListener("message", (e) => {
          if (e.source === frame.contentWindow) resolve(e.data);
        });
        frame.addEventListener("load", () =>
          frame.contentWindow!.postMessage({ type: "render", bytes: w.__rx, scale: 1.5 }, "*", [
            w.__rx,
          ]),
        );
        document.body.append(frame);
      }),
  );

const viewerFrame = (page: Page): Frame =>
  page.frames().find((f) => f.url().endsWith("/admin-viewer/pdf.html"))!;

test("hostile PDFs render to canvases and nothing escapes the sandboxed frame", async ({
  page,
  request,
  baseURL,
  browserName,
}) => {
  test.setTimeout(120_000);
  const files = [hostilePdf(3), ccittPdf(), ROOT_CONFUSION];
  // WebKit refuses the Secure `__Host-` session cookie on http://localhost, so no staff session can
  // exist there. The frame does not care where its bytes came from: the parent page (the /admin
  // document under its real CSP, signed out) gets them from the test instead of the staff route.
  const staff = browserName !== "webkit";
  const ids = staff ? await seed(page, request, baseURL!, files) : [];
  const errors = collectConsoleErrors(page);
  await page.goto("/admin");
  await expect(
    staff
      ? page.getByRole("navigation", { name: "Primary" })
      : page.getByRole("heading", { name: "Sign in to the staff admin" }),
  ).toBeVisible();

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

  const url = page.url();
  for (const [i, [name, expectedPages]] of (
    [
      ["hostile", 3],
      ["ccitt", 1],
      ["confusion", null],
    ] as const
  ).entries()) {
    // Everything the page requests from here on, after the file itself was fetched.
    if (staff) expect(await loadBytes(page, ids[i]!)).toBe(200);
    else
      await page.evaluate((b64) => {
        const raw = atob(b64);
        const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
        (window as unknown as { __rx: ArrayBuffer }).__rx = bytes.buffer;
      }, files[i]!.toString("base64"));
    // Every request in any frame, and apart from those the frame's own: the signed-out /admin page
    // keeps prefetching its sign-in route while the frame draws.
    const requests: string[] = [];
    const frameRequests: string[] = [];
    const onRequest = (r: Request) => {
      requests.push(r.url());
      if (r.frame() !== page.mainFrame()) frameRequests.push(r.url());
    };
    page.on("request", onRequest);
    const reply = await renderInFrame(page);

    const frame = viewerFrame(page);
    const canvases = await frame.locator("canvas").count();
    if (expectedPages !== null) {
      expect(reply).toEqual({ type: "rendered", pages: expectedPages, total: expectedPages });
      expect(canvases).toBe(expectedPages);
    } else {
      // The documented residual: whatever pdf.js makes of it, the frame answers and stays inert.
      expect(["rendered", "error"]).toContain(reply.type);
      if (reply.type === "rendered") expect(canvases).toBe(reply.pages);
    }

    if (name === "hostile") {
      // Content and an annotation's appearance are both drawn, on every page...
      for (const p of await pixels(frame)) {
        expect(p.blue).toBeGreaterThan(500);
        expect(p.red).toBeGreaterThan(200);
      }
      // ...and a click through the link, launch and button annotations goes nowhere.
      // Real mouse clicks at page coordinates (a locator click waits on scrolling into a frame that
      // sits far below the fold, which WebKit never finishes).
      // No annotation layer was ever built: nothing in the frame can be a link or a control.
      expect(await frame.locator("a, section, input, button, form, select, textarea").count()).toBe(
        0,
      );
      // Scroll the parent (the frame sits at top:3000px) and make sure the canvas is on screen, or
      // the clicks below would land on nothing.
      await page.evaluate(() => document.querySelector("iframe")!.scrollIntoView());
      const canvas = frame.locator("canvas").first();
      const box = (await canvas.boundingBox())!;
      const view = page.viewportSize()!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(view.height);
      for (const [fx, fy] of [
        [0.5, 0.5],
        [0.9, 0.9],
      ] as const)
        await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
      await page.waitForTimeout(500);
    }
    if (name === "ccitt") {
      // The black image is drawn: a blank page here means the image decoder failed silently.
      expect((await pixels(frame))[0]!.black).toBeGreaterThan(5000);
    }
    page.off("request", onRequest);

    // Only our own viewer assets after the file fetch (pdf.html, viewer, pdf.js, decoders, fonts).
    expect(frameRequests.length).toBeGreaterThan(3);
    const ours = (u: string) => {
      const url = new URL(u);
      return url.origin === new URL(baseURL!).origin && url.pathname.startsWith("/admin-viewer/");
    };
    expect(frameRequests.filter((u) => !ours(u))).toEqual([]);
    // Where a staff session exists the parent is quiet too: nothing at all leaves but viewer assets.
    if (staff) expect(requests.filter((u) => !ours(u))).toEqual([]);
    expect(requests.some((u) => u.includes("evil.test"))).toBe(false);
    expect(page.url()).toBe(url);

    // Opaque origin: no cookies, no reach into the parent.
    await expect(frame.evaluate(() => document.cookie)).rejects.toThrow();
    await expect(frame.evaluate(() => window.parent.document)).rejects.toThrow();
    await page.evaluate(() => document.querySelector("iframe")!.remove());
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
