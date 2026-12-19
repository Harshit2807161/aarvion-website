import { MongoServerError, ObjectId } from "mongodb";
import { z } from "zod";
import { getAddress, type AddressDoc, type AddressSnapshot } from "../account/addresses.ts";
import { appendAudit } from "../audit.ts";
import type { UserDoc } from "../auth/users.ts";
import { clearCart, markCartPlacing, readCart } from "../cart/carts.ts";
import { CART_LIMITS, cartPacks } from "../cart/rules.ts";
import { getCartWithRev, type CartView, type PricedLine } from "../cart/service.ts";
import { prepaidTotals, type CartTotals } from "../catalogue/cart-totals.ts";
import { getPurchasableBySlugs } from "../catalogue/queries.ts";
import { withTransaction } from "../db/transaction.ts";
import { getDeps } from "../deps.ts";
import { enqueueOrderNotifications } from "../notifications/enqueue.ts";
import { getRxForUser } from "../prescriptions/prescriptions.ts";
import { GatewayError } from "../providers/types.ts";
import { nextOrderNumber } from "./order-number.ts";
import {
  findOrderByKey,
  applyTransition,
  findOrderForUser,
  getRxSnapshot,
  cancelForRejectedRx,
  insertOrder,
  listUnpaidForCartRev,
  lockRx,
  setGatewayOrderId,
  type OrderDoc,
} from "./orders.ts";
import { checkBeforeCancel } from "./payment.ts";
import { onlinePaymentsEnabled } from "./payments-config.ts";
import { paymentOptions, rxNeeded, rxUsableAt, snapshotLines } from "./rules.ts";
import { initialStatus } from "./status.ts";

const HexId = z.string().regex(/^[0-9a-f]{24}$/);

/** What the checkout sends. No amount is taken from it: `expectedPayablePaise` is only compared. */
export const PlaceOrderInput = z.strictObject({
  idempotencyKey: z.uuid(),
  cartRev: z.int().min(1),
  expectedPayablePaise: z.int().min(0),
  /** The pack label shown for each cart line, in cart order; only compared, like the amount. */
  expectedPacks: z.array(z.string().max(80)).max(CART_LIMITS.perOrder),
  addressId: HexId,
  rxId: HexId.nullable(),
  method: z.enum(["cod", "prepaid"]),
});
export type PlaceOrderInput = z.infer<typeof PlaceOrderInput>;

export type PlaceError =
  | "cart_empty"
  | "cart_changed"
  | "price_changed"
  | "address_not_found"
  | "rx_required"
  | "rx_not_found"
  | "rx_rejected"
  | "rx_expired"
  | "cod_limit"
  | "online_payments_disabled"
  | "earlier_order_paid";

/**
 * A refusal. `cart_changed` and `price_changed` carry the fresh cart and the `rev` of exactly that
 * cart (`getCartWithRev`, after any prune of retired lines), so a resubmit with `cartRev` set to
 * it and the shown payable is accepted without another checkout read.
 */
export type PlaceRefusal = {
  ok: false;
  error: PlaceError;
  cart?: CartView;
  cartRev?: number;
  /** With `cart`, while online payment is on: that cart's totals if paid online. */
  prepaidTotals?: CartTotals;
  /** `earlier_order_paid`: the order a gateway check just found paid (it took the cart). */
  orderNumber?: string;
};

/** A 409 with the fresh cart and its `rev`. */
export async function cartRefusal(
  userId: ObjectId,
  error: "cart_changed" | "price_changed",
  now: Date,
): Promise<PlaceRefusal> {
  const { view, rev } = await getCartWithRev(userId, now);
  return {
    ok: false,
    error,
    cart: view,
    cartRev: rev,
    ...(onlinePaymentsEnabled() ? { prepaidTotals: prepaidTotals(view.totals) } : {}),
  };
}

/** What a checked placement puts on the order. */
export type PlacementDraft = Pick<OrderDoc, "lines" | "totals" | "address" | "rxRequired" | "rxId">;

function addressSnapshot(a: AddressDoc): AddressSnapshot {
  return {
    name: a.name,
    mobile: a.mobile,
    line1: a.line1,
    line2: a.line2,
    ...(a.landmark === undefined ? {} : { landmark: a.landmark }),
    pincode: a.pincode,
    city: a.city,
    state: a.state,
  };
}

/**
 * The checks of a placement after the replay, in the ruling's fixed order, writing nothing (except
 * that the fresh cart of a 409 is `getCartWithRev`'s, which prunes retired lines):
 *
 * 1. Cart: none or no lines is `cart_empty`; a `rev` other than `cartRev`, a line no longer
 *    purchasable, or a cap broken is `cart_changed`.
 * 2. Price: the payable, for the chosen method (`prepaidTotals`), of the cart repriced from Mongo
 *    (`getPurchasableBySlugs`, never the body or a cache) against `expectedPayablePaise`, and each
 *    line's pack label against `expectedPacks` (`price_changed`). Both 409s carry the fresh cart
 *    and its `rev` (`cartRefusal`).
 * 3. Address: one of the user's own (`address_not_found`, the same answer for another user's).
 * 4. Rx, only when a line needs one: `rx_required`, `rx_not_found` (another user's too), then
 *    `rxUsableAt` at `now`, the placement time. An `rxId` with no Rx line is ignored, not kept.
 * 5. Method: prepaid while `onlinePaymentsEnabled()` is false is `online_payments_disabled`; COD
 *    over `COD_LIMIT_PAISE` is `cod_limit`. Together they refuse any payable over the COD cap
 *    until online payments are live.
 */
export async function preparePlacement(i: {
  user: UserDoc;
  input: PlaceOrderInput;
  now: Date;
}): Promise<{ ok: true; draft: PlacementDraft } | PlaceRefusal> {
  const input = PlaceOrderInput.parse(i.input);
  const userId = i.user._id;

  const cart = await readCart(userId);
  if (!cart || cart.lines.length === 0) return { ok: false, error: "cart_empty" };
  const found = await getPurchasableBySlugs(cart.lines.map((l) => l.slug));
  const priced: PricedLine[] = cart.lines.flatMap((l) => {
    const p = found.get(l.slug);
    return p ? [{ ...p, qty: l.qty }] : [];
  });
  if (
    cart.rev !== input.cartRev ||
    priced.length !== cart.lines.length ||
    cart.lines.some((l) => l.qty < 1 || l.qty > CART_LIMITS.perProduct) ||
    cartPacks(cart.lines) > CART_LIMITS.perOrder
  ) {
    return cartRefusal(userId, "cart_changed", i.now);
  }
  const { lines, totals: codTotals } = snapshotLines(priced);
  // The order stores the totals of its method, so every later amount (gateway, webhook, refund,
  // cash) is the one payable. Nothing changes an order's method after this.
  const totals = input.method === "prepaid" ? prepaidTotals(codTotals) : codTotals;
  // A corrected label can change the tablets in a pack and leave its price: still not what was shown.
  if (
    totals.payablePaise !== input.expectedPayablePaise ||
    lines.some((l, i) => l.packLabel !== input.expectedPacks[i])
  ) {
    return cartRefusal(userId, "price_changed", i.now);
  }

  const address = await getAddress(userId, input.addressId);
  if (!address) return { ok: false, error: "address_not_found" };

  const rxRequired = rxNeeded(lines);
  let rxId: ObjectId | null = null;
  if (rxRequired) {
    if (input.rxId === null) return { ok: false, error: "rx_required" };
    const rx = await getRxForUser(new ObjectId(input.rxId), userId);
    if (!rx) return { ok: false, error: "rx_not_found" };
    const usable = rxUsableAt(rx, i.now);
    if (usable !== "ok") return { ok: false, error: usable };
    rxId = rx._id;
  }

  const options = paymentOptions({
    payablePaise: codTotals.payablePaise,
    onlineEnabled: onlinePaymentsEnabled(),
  });
  if (input.method === "prepaid" && !options.online) {
    return { ok: false, error: "online_payments_disabled" };
  }
  if (input.method === "cod" && !options.cod.allowed) return { ok: false, error: "cod_limit" };

  return {
    ok: true,
    draft: { lines, totals, address: addressSnapshot(address), rxRequired, rxId },
  };
}

/** What the browser checkout needs to take the payment of one order. */
export type GatewayHandoff = {
  gatewayOrderId: string;
  amountPaise: number;
  keyId: string;
  number: string;
};

export type EnsureGatewayResult =
  | { ok: true; handoff: GatewayHandoff }
  | { ok: false; error: "not_payable" | "gateway_unavailable" };

/**
 * The gateway order a prepaid `pending_payment` order is paid through, created at most once per
 * order: a stored `payment.gatewayOrderId` is reused, else one is created for the order's payable
 * (receipt = the order number) and linked with a write conditional on none being stored. When
 * that write loses (a concurrent call linked one first, or the order left `pending_payment`), the
 * order is read again and its stored id handed off, or `not_payable`. The losing call's gateway
 * order is never paid, and Razorpay expires it. A gateway failure is `gateway_unavailable`, and
 * nothing is stored, so a retry (`/pay`) creates one then.
 *
 * `not_payable` too when the order's Rx is rejected: an order the rejection could not cancel (its
 * payment could not be checked) must not take money while it waits to be ended.
 *
 * Callers must pass a freshly read order. A stale copy whose `gatewayOrderId` is still null makes
 * every call create another gateway order before the link loses (only the stored one is ever
 * handed off or paid, but the extras are left unused at the gateway).
 */
export async function ensureGatewayOrder(order: OrderDoc, now: Date): Promise<EnsureGatewayResult> {
  if (order.payment.method !== "prepaid" || order.status !== "pending_payment") {
    return { ok: false, error: "not_payable" };
  }
  if (order.rxId !== null && (await getRxSnapshot(order.rxId))?.status === "rejected") {
    return { ok: false, error: "not_payable" };
  }
  const gateway = getDeps().payments;
  const keyId = gateway.publicKeyId;
  if (keyId === null) return { ok: false, error: "gateway_unavailable" };
  const handoff = (gatewayOrderId: string): EnsureGatewayResult => ({
    ok: true,
    handoff: {
      gatewayOrderId,
      amountPaise: order.totals.payablePaise,
      keyId,
      number: order.number,
    },
  });
  if (order.payment.gatewayOrderId !== null) return handoff(order.payment.gatewayOrderId);

  let created: { gatewayOrderId: string };
  try {
    created = await gateway.createOrder({
      amountPaise: order.totals.payablePaise,
      receipt: order.number,
      notes: { orderId: order._id.toHexString() },
    });
  } catch (e) {
    if (e instanceof GatewayError) return { ok: false, error: "gateway_unavailable" };
    throw e;
  }
  if (await setGatewayOrderId(order._id, created.gatewayOrderId, now)) {
    return handoff(created.gatewayOrderId);
  }
  const current = await findOrderForUser(order.number, order.userId);
  const stored = current?.payment.gatewayOrderId ?? null;
  return current?.status === "pending_payment" && stored !== null
    ? handoff(stored)
    : { ok: false, error: "not_payable" };
}

/** A cart that moved between the checks and the transaction: abort, answer `cart_changed`. */
class CartMoved extends Error {}

const isKeyReplay = (e: unknown) =>
  e instanceof MongoServerError &&
  e.code === 11000 &&
  (e.keyPattern?.idempotencyKey !== undefined ||
    e.message.includes("userId_idempotencyKey_unique"));

/**
 * Places an order from the user's server cart, priced on the server, in the ruling's order:
 *
 * 1. Replay: an order with this `(userId, idempotencyKey)` is returned as it is (`replay: true`),
 *    even after its cart was cleared, before any other read.
 * 2. `preparePlacement`'s checks (cart, price, address, Rx, method); a refusal writes nothing.
 * 3. The order number, taken outside the transaction, so a failed placement leaves a gap.
 * 4. One transaction: the user's other `pending_payment` orders of the same `cartRev` are
 *    cancelled `superseded` by `system` (at most one unpaid order per cart revision), except one
 *    whose payment checks are blocked: it is first asked about at the gateway, outside the
 *    transaction (`checkBeforeCancel`); a captured payment places it instead, and one the gateway
 *    cannot answer for is left in place for the sweep and staff; the order
 *    insert (at `initialStatus(method)`, empty history, payment `pending`, `createdAt` = `now`,
 *    when the Rx was judged); a write to the cart at `cartRev` (COD
 *    clears it; prepaid marks it `placing` and keeps the lines), whose miss (a cart edited since
 *    the checks, or deleted by an erase) aborts it as `cart_changed`, with the fresh cart and its
 *    `rev`; and the `order.place` audit row (method, packs and payable only). A
 *    order on an Rx, COD or prepaid, also reads that Rx under its lock (`lockRx`), so a staff decision
 *    committing meanwhile conflicts with the placement: if the Rx reads rejected here (rejected
 *    after the checks), the order is cancelled at once (`cancelForRejectedRx`, by `system`, with
 *    its one `rx_rejected` message) and returned cancelled; otherwise the decision's cascade sees it. An
 *    E11000 on the idempotency index is a concurrent call with the same key (the index is per
 *    user, so another user's key never collides): the first order is returned as a replay. Any other
 *    error, an unknown commit result included, is rethrown; a retry with the same key replays.
 * 5. Prepaid: after the commit, `ensureGatewayOrder`. A gateway failure still returns the order
 *    (with no gateway order) and the client retries through `/pay`. Its cart is kept until the
 *    payment is captured.
 *
 * Nothing here logs.
 */
export async function placeOrder(i: {
  user: UserDoc;
  input: PlaceOrderInput;
  now: Date;
}): Promise<{ ok: true; replay: boolean; order: OrderDoc } | PlaceRefusal> {
  const input = PlaceOrderInput.parse(i.input);
  const { user, now } = i;
  const userId = user._id;

  const prior = await findOrderByKey(userId, input.idempotencyKey);
  if (prior) return { ok: true, replay: true, order: prior };

  // An earlier unpaid placement of this cart whose payment checks are blocked is asked about at
  // the gateway before it may be superseded (outside the transaction: it is a network call). A
  // payment that pays it places it and takes the cart (`earlier_order_paid`); a mismatch (now in
  // the staff queue) or no answer leaves it in place, so two unpaid orders of this cart revision
  // can coexist until staff or the webhook settle the older one.
  const cleared = new Set<string>();
  for (const earlier of await listUnpaidForCartRev(userId, input.cartRev)) {
    const check = await checkBeforeCancel(earlier, now, "placement");
    if (check === "clear") cleared.add(earlier._id.toHexString());
    // That order just went through and took the cart: say so, so nobody pays twice.
    if (check === "paid")
      return { ok: false, error: "earlier_order_paid", orderNumber: earlier.number };
  }

  const checked = await preparePlacement({ user, input, now });
  if (!checked.ok) return checked;
  const { draft } = checked;

  const order: OrderDoc = {
    _id: new ObjectId(),
    number: await nextOrderNumber(now),
    userId,
    idempotencyKey: input.idempotencyKey,
    cartRev: input.cartRev,
    status: initialStatus(input.method),
    ...draft,
    payment: {
      method: input.method,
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
  };

  let placed = order;
  try {
    placed = await withTransaction(async (session) => {
      // Judge the Rx again, under its lock, for both methods: a rejection that committed after the
      // checks must end the order here, before a prepaid customer is sent to pay for it.
      const rx = order.rxId !== null ? await lockRx(order.rxId, session) : null;
      // At most one unpaid order per cart revision: an earlier unpaid placement of this cart
      // (dismissed checkout, another choice) is cancelled `superseded` first, so its gateway order
      // can no longer be kept as a second live order. A late payment on it takes the automatic
      // refund path and the sweep covers a lost webhook. A conflict means it was paid meanwhile
      // (the capture bumps the cart's `rev`): abort as `cart_changed`.
      for (const earlier of await listUnpaidForCartRev(userId, input.cartRev, session)) {
        // Blocked and not cleared by the gateway check above (unanswered, or blocked since):
        // never cancelled blind.
        if (earlier.payment.checkBlocked === true && !cleared.has(earlier._id.toHexString())) {
          continue;
        }
        const res = await applyTransition({
          order: earlier,
          event: { type: "cancel", reason: "superseded" },
          by: "system",
          actor: { type: "system" },
          now,
          session,
        });
        if (!res.ok) {
          if (res.error === "conflict") throw new CartMoved();
          throw new Error(`placeOrder: supersede refused: ${res.error}`);
        }
      }
      await insertOrder(order, session);
      // Both methods write the cart document, so a privacy erase (which deletes it) conflicts with
      // a placement in flight: COD clears it, prepaid marks it and keeps the lines until payment.
      const cartWritten =
        input.method === "cod"
          ? await clearCart(userId, input.cartRev, now, session)
          : await markCartPlacing(userId, input.cartRev, order._id, now, session);
      if (!cartWritten) throw new CartMoved();
      await appendAudit(
        {
          at: now,
          action: "order.place",
          actor: { type: "user", userId, role: user.role },
          target: { type: "order", id: order._id.toHexString() },
          meta: {
            method: input.method,
            packs: cartPacks(draft.lines),
            payablePaise: draft.totals.payablePaise,
          },
        },
        { session },
      );
      if (rx?.status === "rejected") {
        return (await cancelForRejectedRx(order, { type: "system" }, now, session)).order;
      }
      // A COD order is placed now (a prepaid one is placed by its capture): `order_placed`.
      if (input.method === "cod") {
        await enqueueOrderNotifications({ order, from: null, now, session });
      }
      return order;
    });
  } catch (e) {
    if (e instanceof CartMoved) {
      return cartRefusal(userId, "cart_changed", now);
    }
    if (isKeyReplay(e)) {
      const first = await findOrderByKey(userId, input.idempotencyKey);
      if (first) return { ok: true, replay: true, order: first };
    }
    throw e;
  }

  if (input.method === "prepaid" && (await ensureGatewayOrder(placed, now)).ok) {
    const linked = await findOrderByKey(userId, input.idempotencyKey);
    if (linked) return { ok: true, replay: false, order: linked };
  }
  return { ok: true, replay: false, order: placed };
}
