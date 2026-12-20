import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { addAddress } from "../../src/server/account/addresses";
import type { UserDoc } from "../../src/server/auth/users";
import { CARTS_COLLECTION, readCart } from "../../src/server/cart/carts";
import { addToCart, getCart } from "../../src/server/cart/service";
import { prepaidTotals } from "../../src/server/catalogue/cart-totals";
import { CATEGORY_LIST } from "../../src/server/catalogue/categories";
import { PRODUCTS_COLLECTION } from "../../src/server/catalogue/collections";
import { seedCatalogue } from "../../src/server/catalogue/seed";
import { getDb } from "../../src/server/db/client";
import { getDeps } from "../../src/server/deps";
import { insertOrder, type OrderDoc } from "../../src/server/orders/orders";
import type { PlaceOrderInput } from "../../src/server/orders/place";
import { snapshotLines } from "../../src/server/orders/rules";
import { PRESCRIPTIONS_COLLECTION, type RxDoc } from "../../src/server/prescriptions/prescriptions";
import { catalogueDocs } from "./catalogue";
import { signedIn } from "./session";

const DAY_MS = 86_400_000;
let seq = 0;

/** An approved Rx of `userId`, dated 30 days before the clock (`getDeps().now()`), no valid-until. */
export async function seedRx(userId: ObjectId, overrides: Partial<RxDoc> = {}): Promise<RxDoc> {
  const now = getDeps().now();
  const _id = overrides._id ?? new ObjectId();
  const doc: RxDoc = {
    _id,
    userId,
    patientName: "Test Patient",
    declaration: { version: "test", at: now },
    file: {
      key: `rx/${userId.toHexString()}/${_id.toHexString()}.webp`,
      contentType: "image/webp",
      kind: "image",
      pages: 1,
      bytes: 1000,
      sha256: "0".repeat(64),
    },
    status: "approved",
    review: null,
    rxDate: new Date(now.getTime() - 30 * DAY_MS),
    validUntil: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
  await (await getDb()).collection<RxDoc>(PRESCRIPTIONS_COLLECTION).insertOne(doc);
  return doc;
}

/**
 * Inserts a valid COD `placed` order of the seeded `sacuwin-100` x 2, created at the clock, with
 * no history and `rev` 0. Unless `rxId` is overridden, an approved Rx of the order's user is seeded for it.
 */
export async function seedOrder(overrides: Partial<OrderDoc> = {}): Promise<OrderDoc> {
  const now = getDeps().now();
  const userId = overrides.userId ?? new ObjectId();
  const product = catalogueDocs().find((p) => p.slug === "sacuwin-100")!;
  const { lines, totals } = snapshotLines([
    { ...product, image: product.cutout ?? product.images[0]!, qty: 2 },
  ]);
  const rxId = "rxId" in overrides ? overrides.rxId! : (await seedRx(userId))._id;
  const n = ++seq; // taken before any await: parallel seeds must not share a number
  // Order messages go on the channels the account has, so an order of a user nobody made still
  // needs one: a customer with a verified phone and email (an existing user is left as it is).
  await (await getDb()).collection<UserDoc>("users").updateOne(
    { _id: userId },
    {
      $setOnInsert: {
        phone: `+9197${String(20_000_000 + n).padStart(8, "0")}`,
        email: `orders-${n}@example.com`,
        phoneVerifiedAt: now,
        emailVerifiedAt: now,
        role: "customer",
        createdAt: now,
        updatedAt: now,
        lastLoginAt: now,
      },
    },
    { upsert: true },
  );
  const doc: OrderDoc = {
    _id: new ObjectId(),
    number: `AAR-2611-${String(n).padStart(5, "0")}`,
    userId,
    idempotencyKey: randomUUID(),
    cartRev: 1,
    status: "placed",
    lines,
    totals,
    address: {
      name: "Test Customer",
      mobile: "9876543210",
      line1: "1 Test Street",
      line2: "Test Area",
      pincode: "400001",
      city: "Mumbai",
      state: "Maharashtra",
    },
    rxRequired: true,
    rxId,
    payment: {
      method: "cod",
      status: "pending",
      gatewayOrderId: null,
      paymentId: null,
      paidAt: null,
      codCollectedAt: null,
      refund: null,
    },
    cancel: null,
    shipment: null,
    statusHistory: [],
    createdAt: now,
    updatedAt: now,
    rev: 0,
    ...overrides,
  };
  await insertOrder(doc);
  return doc;
}

/** A default address of `userId` (Delhi), returning its id. */
export async function seedAddress(userId: ObjectId): Promise<string> {
  const res = await addAddress(
    userId,
    {
      name: "Asha Rao",
      mobile: "9876543210",
      line1: "Flat 404 Zebra Residency",
      line2: "Shahdara",
      pincode: "110092",
      city: "New Delhi",
      state: "Delhi",
      makeDefault: true,
    },
    getDeps().now(),
  );
  if (!res.ok) throw new Error(res.error);
  return res.address.id;
}

/** A test product: a copy of the seeded Sacuwin 100 under `slug`, with `extra` fields. */
export async function insertTestProduct(slug: string, extra: Record<string, unknown>) {
  const base = catalogueDocs().find((p) => p.slug === "sacuwin-100")!;
  await (
    await getDb()
  )
    .collection(PRODUCTS_COLLECTION)
    .insertOne({ ...base, slug, familySlug: slug, ...extra });
}

/** Replaces the user's cart with `lines`, added through `addToCart`. */
export async function fillCart(userId: ObjectId, lines: [string, number][]): Promise<void> {
  await (await getDb()).collection(CARTS_COLLECTION).deleteOne({ _id: userId });
  for (const [slug, n] of lines) {
    if (!(await addToCart(userId, slug, n, getDeps().now())).ok) throw new Error(slug);
  }
}

export type Shopper = { user: UserDoc; cookie: string; addressId: string; rx: RxDoc };

/**
 * A shopper ready to place an order: the catalogue seeded at the clock, a new signed-in user with
 * a default address and an approved Rx, and Sacuwin 100 x 2 (payable 77,400) in the cart at rev 1.
 */
export async function seedShopper(): Promise<Shopper> {
  const now = getDeps().now();
  await seedCatalogue(await getDb(), { categories: CATEGORY_LIST, products: catalogueDocs() }, now);
  const { user, cookie } = await signedIn();
  const shopper = {
    user,
    cookie,
    addressId: await seedAddress(user._id),
    rx: await seedRx(user._id),
  };
  await fillCart(user._id, [["sacuwin-100", 2]]);
  return shopper;
}

/**
 * Gives `userId` a verified email, so the account has both channels. A seeded shopper has a phone
 * only, and order messages are queued only on channels the account has (V3 m12).
 */
export async function addVerifiedEmail(userId: ObjectId, email = "shopper@example.com") {
  await (
    await getDb()
  )
    .collection<UserDoc>("users")
    .updateOne({ _id: userId }, { $set: { email, emailVerifiedAt: getDeps().now() } });
}

/** The input a checkout would send for the shopper's current cart, COD with their Rx. */
export async function placeInput(
  s: Shopper,
  o: Partial<PlaceOrderInput> = {},
): Promise<PlaceOrderInput> {
  const cart = await getCart(s.user._id, getDeps().now());
  return {
    idempotencyKey: randomUUID(),
    cartRev: (await readCart(s.user._id))?.rev ?? 1,
    expectedPayablePaise: (o.method === "prepaid" ? prepaidTotals(cart.totals) : cart.totals)
      .payablePaise,
    expectedPacks: cart.lines.map((l) => l.packLabel),
    addressId: s.addressId,
    rxId: s.rx._id.toHexString(),
    method: "cod",
    ...o,
  };
}
