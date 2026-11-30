import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { getDb } from "../../src/server/db/client";
import { getDeps } from "../../src/server/deps";
import { insertOrder, type OrderDoc } from "../../src/server/orders/orders";
import { snapshotLines } from "../../src/server/orders/rules";
import { PRESCRIPTIONS_COLLECTION, type RxDoc } from "../../src/server/prescriptions/prescriptions";
import { catalogueDocs } from "./catalogue";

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
  seq += 1;
  const doc: OrderDoc = {
    _id: new ObjectId(),
    number: `AAR-2611-${String(seq).padStart(5, "0")}`,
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
