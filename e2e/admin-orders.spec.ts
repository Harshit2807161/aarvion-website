import { MongoClient } from "mongodb";
import { expect, test, type Browser, type BrowserContext } from "@playwright/test";
import { collectConsoleErrors } from "./helpers/console";
import {
  newShopper,
  placeCodOrder,
  pressOnFakeGateway,
  randomIp,
  reachReview,
  seedCart,
} from "./helpers/checkout";
import { signInByApi } from "./helpers/rx-api";
import { e2eDbName } from "./helpers/db";

/**
 * The staff order screens against the real server (D18 parts C and D): an operations session takes a
 * cash on delivery order from placed to delivered with cash, through the real list and detail
 * pages and the real `POST .../actions` route (its `strictObject` body, the Origin check, the
 * audited detail re-read), under the admin CSP. Component tests mock `fetch`; this is the one
 * place the page's request bodies meet the server's schema. Also: a stale order, and the refusal
 * of a confirm on an order whose Rx is not approved yet, a real cancel with its note, and a
 * shipped prepaid order the courier returned to sender (D24 I2), refunded through the fake gateway.
 */
const URI =
  process.env.MONGODB_URI ?? "mongodb://localhost:27017/?replicaSet=rs0&directConnection=true";
const DB = e2eDbName();

/** An operations user in the store, signed in on a page of its own browser context. */
async function signInOps(client: MongoClient, browser: Browser, baseURL: string | undefined) {
  const email = `e2e-ops-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
  const now = new Date();
  await client
    .db(DB)
    .collection("users")
    .insertOne({
      email,
      emailVerifiedAt: now,
      name: "E2E Operations",
      role: "operations",
      staff: { displayName: "E2E Operations", pharmacistRegNo: null },
      createdAt: now,
      updatedAt: now,
      lastLoginAt: now,
    });
  const ctx = await browser.newContext({ baseURL });
  const page = await ctx.newPage();
  const errors = collectConsoleErrors(page);
  await signInByApi(page.request, new URL(baseURL!).origin, randomIp(), email);
  return { ctx, page, errors };
}

test("operations: confirm, pack, ship, deliver with cash, and a stale order", async ({
  page,
  browser,
  baseURL,
}) => {
  const shopper = await newShopper(page, baseURL);
  const number = await placeCodOrder(page, shopper);

  const client = new MongoClient(URI, { serverSelectionTimeoutMS: 5_000 });
  const orders = client.db(DB).collection("orders");
  let ctx: BrowserContext | undefined;
  try {
    const session = await signInOps(client, browser, baseURL);
    ctx = session.ctx;
    const { page: ops, errors } = session;

    // The list finds the order by its exact number and links to it.
    await ops.goto(`/admin/orders?number=${number}`);
    await ops.getByRole("link", { name: number }).click();
    await expect(ops.getByRole("heading", { level: 1, name: new RegExp(number) })).toBeVisible();
    // Operations see the Rx as a status only.
    await expect(ops.getByText("Under review")).toBeVisible();

    // The Rx is still under review: a confirm is refused with its own message, and the order stays.
    await ops.getByRole("button", { name: "Confirm order" }).click();
    await expect(
      ops.getByText("The prescription on this order is not valid now. Check it before going on."),
    ).toBeVisible();

    // The pharmacist approves. Done in the store on purpose: this spec tests the order screens, and
    // the pharmacist's review has its own e2e (prescriptions.spec.ts, admin-viewer.spec.ts).
    const order = await orders.findOne({ number });
    await client
      .db(DB)
      .collection("prescriptions")
      .updateOne(
        { _id: order!.rxId },
        {
          $set: { status: "approved", rxDate: new Date(Date.now() - 86_400_000), validUntil: null },
        },
      );
    await ops.reload();
    await ops.getByRole("button", { name: "Confirm order" }).click();
    await expect(ops.getByText("Order confirmed.")).toBeVisible();

    // Another change lands first: the click is answered stale, the order reloads, a retry works.
    await orders.updateOne({ number }, { $inc: { rev: 1 } });
    await ops.getByRole("button", { name: "Mark packed" }).click();
    await expect(
      ops.getByText("This order changed while you were looking at it. Check it and try again."),
    ).toBeVisible();
    await ops.getByRole("button", { name: "Mark packed" }).click();
    await expect(ops.getByText("Order marked as packed.")).toBeVisible();

    // Ship: the AWB goes as typed (spaces) and the server normalises it.
    await ops.getByRole("button", { name: "Ship order" }).click();
    await ops.getByLabel("Courier").fill("Blue Dart");
    await ops.getByLabel("AWB").fill("7743 2209 187");
    await ops.getByLabel("Tracking link (https)").fill("https://www.bluedart.com/tracking?awb=1");
    await ops.getByRole("button", { name: "Mark shipped" }).click();
    await expect(ops.getByText("Order marked as shipped.")).toBeVisible();
    expect((await orders.findOne({ number }))!.shipment).toMatchObject({
      courier: "Blue Dart",
      awb: "77432209187",
    });

    // Deliver a COD order: "Cash collected?" must be answered.
    await ops.getByRole("button", { name: "Mark delivered" }).click();
    await ops.getByRole("button", { name: "Confirm delivery" }).click();
    await expect(ops.getByText("Say whether the cash was collected.")).toBeVisible();
    await ops.getByRole("radio", { name: "Yes, cash collected" }).check();
    await ops.getByRole("button", { name: "Confirm delivery" }).click();
    await expect(ops.getByText("Order marked as delivered.")).toBeVisible();
    await expect(ops.getByText("Nothing more to do on this order.")).toBeVisible();
    expect((await orders.findOne({ number }))!.payment).toMatchObject({
      codCollectedAt: expect.any(Date),
    });
    // The payment stays "pending" by design; staff must read the cash as collected, not unpaid (V3 M1).
    await expect(ops.getByText("COD · Cash collected")).toBeVisible();
    await expect(ops.getByText("COD · Unpaid")).toHaveCount(0);
    await ops.goto(`/admin/orders?number=${number}`);
    await expect(ops.getByRole("row", { name: new RegExp(number) })).toContainText(
      "COD · Cash collected",
    );

    expect(errors().filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
  } finally {
    await ctx?.close();
    await client.close();
  }
});

test("operations: cancel a placed order with a reason and a note", async ({
  page,
  browser,
  baseURL,
}) => {
  const shopper = await newShopper(page, baseURL);
  const number = await placeCodOrder(page, shopper);
  const client = new MongoClient(URI, { serverSelectionTimeoutMS: 5_000 });
  let ctx: BrowserContext | undefined;
  try {
    const session = await signInOps(client, browser, baseURL);
    ctx = session.ctx;
    const ops = session.page;
    await ops.goto(`/admin/orders/${number}`);
    await ops.getByRole("button", { name: "Cancel order" }).click();

    // No reason is preset: the cancel is refused until one is chosen, and nothing is sent.
    await ops.getByRole("button", { name: "Cancel this order" }).click();
    await expect(ops.getByText("Choose a reason for the cancellation.")).toBeVisible();
    await ops.getByLabel("Reason").selectOption({ label: "Out of stock" });
    await ops.getByLabel("Note (optional)").fill("Sold out at the warehouse");
    await ops.getByRole("button", { name: "Cancel this order" }).click();

    // A cash on delivery order has nothing to refund: the result is the plain sentence.
    await expect(ops.getByText("Order cancelled.")).toBeVisible();
    const order = await client.db(DB).collection("orders").findOne({ number });
    expect(order).toMatchObject({
      status: "cancelled",
      cancel: { reason: "out_of_stock", note: "Sold out at the warehouse", by: "staff" },
    });
    expect(session.errors().filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
  } finally {
    await ctx?.close();
    await client.close();
  }
});

test("operations: a shipped prepaid order returned to sender is cancelled and refunded", async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const shopper = await newShopper(page, baseURL);
  await seedCart(page, shopper, 2);
  await reachReview(page, "online");
  await page.getByRole("button", { name: "Place order" }).click();
  await pressOnFakeGateway(page, "Pay");
  await page.waitForURL(/\/order\/AAR-\d{4}-\d{5,}$/);
  const number = /AAR-\d{4}-\d{5,}/.exec(page.url())![0];
  await expect(page.getByText("Paid online", { exact: true }).first()).toBeVisible();

  const client = new MongoClient(URI, { serverSelectionTimeoutMS: 5_000 });
  const orders = client.db(DB).collection("orders");
  let ctx: BrowserContext | undefined;
  try {
    // Seed it shipped: confirm, pack and ship through the screens are the first test's job.
    const at = new Date();
    const step = (from: string, to: string) => ({ from, to, at, by: "staff" });
    const typed = client.db(DB).collection<{ number: string; statusHistory: object[] }>("orders");
    const moved = await typed.updateOne(
      { number, status: "placed", "payment.status": "paid" },
      {
        $set: {
          status: "shipped",
          shipment: { courier: "Blue Dart", awb: "77432209187", trackingUrl: null },
          updatedAt: at,
        },
        $push: {
          statusHistory: {
            $each: [
              step("placed", "confirmed"),
              step("confirmed", "packed"),
              step("packed", "shipped"),
            ],
          },
        },
        $inc: { rev: 1 },
      },
    );
    expect(moved.modifiedCount).toBe(1);

    const session = await signInOps(client, browser, baseURL);
    ctx = session.ctx;
    const ops = session.page;
    await ops.goto(`/admin/orders/${number}`);
    await ops.getByRole("button", { name: "Returned to sender" }).click();
    await expect(ops.getByText(/^The courier brought this order back\./)).toBeVisible();
    await ops.getByRole("button", { name: /^Mark returned to sender — refunds ₹[\d,]+$/ }).click();
    await expect(ops.getByText(/^Order cancelled as returned to sender\. Refund/)).toBeVisible();
    await expect(ops.getByText("Nothing more to do on this order.")).toBeVisible();
    const order = await orders.findOne({ number });
    expect(order).toMatchObject({ status: "cancelled", cancel: { reason: "rto", by: "staff" } });
    expect(["refund_pending", "refunded"]).toContain(order!.payment.status);

    // The customer's page says why, and that the money is coming back.
    await page.goto(`/order/${number}`);
    await expect(page.getByRole("heading", { name: "Order cancelled" })).toBeVisible();
    await expect(
      page.getByText("The courier could not deliver the order and returned it to us."),
    ).toBeVisible();
    await expect(page.getByText(/^(Refund in progress|Refunded)$/).first()).toBeVisible();
    expect(session.errors().filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
  } finally {
    await ctx?.close();
    await client.close();
  }
});
