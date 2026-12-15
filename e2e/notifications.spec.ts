import { test } from "@playwright/test";
import { collectConsoleErrors } from "./helpers/console";
import { expect, newShopper, placeCodOrder } from "./helpers/checkout";
import { cronUntilDelivered, readOutbox, runNotifyCron } from "./helpers/outbox";
import { rxHeaders } from "./helpers/rx-api";

/**
 * What an order sends, end to end: place a cash-on-delivery order through the checkout, run
 * `GET /api/cron/notify` as Vercel Cron does (Bearer `CRON_SECRET`, generated in
 * `playwright.config.ts`), and read the mock providers' outbox at `/dev/outbox`. Each run signs a
 * fresh address in with its own `x-real-ip`.
 */

/** What the journey typed in or bought, none of which may travel in a message (privacy in messages). */
const PRIVATE = ["Sacuwin", "₹", "Asha Rao", "Lake View", "Karol Bagh", "110005", "9876543210"];
function expectNoPrivateDetails(...parts: (string | undefined)[]) {
  for (const part of parts) {
    expect(part, "the message has a body").toBeTruthy();
    for (const word of PRIVATE) expect(part).not.toContain(word);
  }
}

const isEmail = (subject: string) => (m: { channel: string; payload: { subject?: string } }) =>
  m.channel === "email" && m.payload.subject === subject;

test.describe.configure({ timeout: 90_000 });

test("an order is acknowledged by email, and a cancel by a second, once each", async ({
  page,
  request,
  baseURL,
}) => {
  const errors = collectConsoleErrors(page);
  const shopper = await newShopper(page, baseURL);
  const number = await placeCodOrder(page, shopper);
  await expect(page.getByText("We’ll email you when your order is approved")).toBeVisible();

  // The cron needs its exact Bearer: without it, or with a wrong one, nothing runs.
  expect((await request.get("/api/cron/notify")).status()).toBe(401);
  const wrong = await request.get("/api/cron/notify", { headers: { authorization: "Bearer x" } });
  expect(wrong.status()).toBe(401);
  const received = await cronUntilDelivered(
    request,
    shopper.email,
    isEmail(`We have received your order ${number}`),
  );
  // The link goes to this order, in the text and in the html.
  expect(received.payload.text).toContain(`/order/${number}`);
  expect(received.payload.html).toContain(`/order/${number}`);
  expectNoPrivateDetails(received.payload.html, received.payload.text);

  // Cancel from the order page; the next run sends the cancellation.
  await page.getByRole("button", { name: "Cancel order" }).click();
  const dialog = page.getByRole("dialog", { name: "Cancel this order?" });
  await dialog.locator("label.opt", { hasText: "I ordered by mistake" }).click();
  await dialog.getByRole("button", { name: "Cancel order" }).click();
  await expect(page.getByRole("heading", { name: "Order cancelled", level: 1 })).toBeVisible();
  const cancelled = await cronUntilDelivered(
    request,
    shopper.email,
    isEmail(`Order ${number} is cancelled`),
  );
  expect(cancelled.payload.text).toContain(`/order/${number}`);
  expectNoPrivateDetails(cancelled.payload.html, cancelled.payload.text);

  // A third run finds nothing due for this address: still exactly the two order emails. (Read
  // straight after the run, so a duplicate sent later by another worker's cron is not seen; it
  // cannot make this fail.)
  await runNotifyCron(request);
  const order = (await readOutbox(request, shopper.email)).filter((m) =>
    m.payload.subject?.includes(number),
  );
  expect(order.map((m) => m.payload.subject)).toEqual([
    `We have received your order ${number}`,
    `Order ${number} is cancelled`,
  ]);
  expect(errors()).toEqual([]);
});

test("a verified phone also gets the order's text message", async ({ page, request, baseURL }) => {
  const errors = collectConsoleErrors(page);
  const shopper = await newShopper(page, baseURL);
  const headers = rxHeaders(shopper.origin, shopper.ip);
  const phone = `+919${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;

  // Add and verify the phone through the account's own routes (the session is minutes old, so the
  // step-up check passes). The code goes out as an SMS in the outbox.
  const send = await page.request.post("/api/account/channels/send", {
    headers,
    data: { channel: "phone", identifier: phone },
  });
  expect(send.status()).toBe(200);
  const otp = (await readOutbox(request, phone)).find((m) => m.channel === "sms");
  const code = /\d{6}/.exec(otp?.payload.text ?? "")?.[0];
  expect(code).toBeTruthy();
  const verify = await page.request.post("/api/account/channels/verify", {
    headers,
    data: { channel: "phone", identifier: phone, code },
  });
  expect(verify.status()).toBe(200);

  const number = await placeCodOrder(page, shopper);
  await expect(
    page.getByText("We’ll text and email you when your order is approved"),
  ).toBeVisible();
  const sms = await cronUntilDelivered(
    request,
    phone,
    (m) => m.channel === "sms" && m.payload.templateId === "order_placed",
  );
  expect(sms.payload.text).toContain(number);
  expectNoPrivateDetails(sms.payload.text, JSON.stringify(sms.payload));
  expect(errors()).toEqual([]);
});
