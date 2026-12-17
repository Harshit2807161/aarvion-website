import { MongoClient } from "mongodb";
import { expect, test } from "@playwright/test";
import { collectConsoleErrors } from "./helpers/console";
import { newShopper, placeCodOrder, randomIp } from "./helpers/checkout";
import { signInByApi } from "./helpers/rx-api";

/**
 * The staff order screens against the real server (D18 part C): an operations session takes a
 * cash on delivery order from placed to delivered with cash, through the real list and detail
 * pages and the real `POST .../actions` route (its `strictObject` body, the Origin check, the
 * audited detail re-read), under the admin CSP. Component tests mock `fetch`; this is the one
 * place the page's request bodies meet the server's schema. Also: a stale order, and the refusal
 * of a confirm on an order whose Rx is not approved yet.
 */
const URI =
  process.env.MONGODB_URI ?? "mongodb://localhost:27017/?replicaSet=rs0&directConnection=true";
const DB = "aarvion_e2e";

test("operations: confirm, pack, ship, deliver with cash, and a stale order", async ({
  page,
  browser,
  baseURL,
}) => {
  const origin = new URL(baseURL!).origin;
  const shopper = await newShopper(page, baseURL);
  const number = await placeCodOrder(page, shopper);

  const client = new MongoClient(URI, { serverSelectionTimeoutMS: 5_000 });
  const email = `e2e-ops-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
  const orders = client.db(DB).collection("orders");
  try {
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
    const ops = await ctx.newPage();
    const errors = collectConsoleErrors(ops);
    await signInByApi(ops.request, origin, randomIp(), email);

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

    expect(errors().filter((e) => /Content Security Policy/i.test(e))).toEqual([]);
    await ctx.close();
  } finally {
    await client.close();
  }
});
