import type { UserDoc } from "../auth/users.ts";
import { listAddresses, type AddressView } from "../account/addresses.ts";
import { getCartWithRev, type CartView } from "../cart/service.ts";
import { prepaidTotals, type CartTotals } from "../catalogue/cart-totals.ts";
import { getDeps } from "../deps.ts";
import { getRxForUser, listRxForUser, type RxDoc } from "../prescriptions/prescriptions.ts";
import { rxView, type RxListItem } from "../prescriptions/review.ts";
import { listOrdersForUser } from "./orders.ts";
import { COD_LIMIT_PAISE, paymentOptions, rxNeeded, rxUsableAt } from "./rules.ts";
import { itemsLabel } from "./view.ts";

/**
 * The checkout page's model (`GET /api/checkout`). Read-only. Every record is read through the
 * user's own id, so another user's prescription, order or address cannot appear. Prices are the
 * server-priced cart's, never stored ones.
 */
export type CheckoutRxOption = RxListItem & { usable: boolean };
export type CheckoutPastRx = {
  orderNumber: string;
  orderedAt: string;
  itemsLabel: string;
  rx: CheckoutRxOption;
};
export type CheckoutView = {
  cart: CartView;
  cartRev: number;
  addresses: AddressView[];
  rx: { needed: boolean; saved: CheckoutRxOption[]; past: CheckoutPastRx[] };
  payment: {
    onlineEnabled: boolean;
    codLimitPaise: number;
    /** `cart.totals` are the cash-on-delivery ones, and the limit is judged on them. */
    cod: { allowed: boolean; reason: "over_limit" | null };
    /** The same cart paid online; null while online payment is off, so nothing advertises it. */
    prepaidTotals: CartTotals | null;
  };
  keyId: string | null;
};

const PAST_LIMIT = 5;
/** `listRxForUser`'s default page; a shorter list is the user's complete set. */
const RX_LIST_LIMIT = 50;

const option = (doc: RxDoc, now: Date): CheckoutRxOption => ({
  ...rxView(doc, now),
  usable: rxUsableAt(doc, now) === "ok",
});

/**
 * `onlineEnabled` is `onlinePaymentsEnabled()` (O6, `payments-config.ts`), injected until that
 * module is on main. With online payments off the browser gets no key id.
 */
export async function getCheckout(
  user: UserDoc,
  now: Date,
  opts: { onlineEnabled: boolean },
): Promise<CheckoutView> {
  // The rev comes from the same read as the priced lines (it may prune; the rev is then the pruned cart's).
  const { view: cart, rev: cartRev } = await getCartWithRev(user._id, now);
  const [addresses, rxDocs, orders] = await Promise.all([
    listAddresses(user._id),
    listRxForUser(user._id),
    listOrdersForUser(user._id),
  ]);

  const byId = new Map<string, RxDoc>(rxDocs.map((r) => [r._id.toHexString(), r]));
  const past: CheckoutPastRx[] = [];
  const seen = new Set<string>();
  let reads = 0;
  for (const o of orders) {
    if (past.length >= PAST_LIMIT || reads >= PAST_LIMIT) break;
    if (!o.rxId) continue;
    const id = o.rxId.toHexString();
    if (seen.has(id)) continue;
    seen.add(id);
    // Ownership in the filter: an Rx of someone else reads as missing and is skipped. Only a
    // record missing from the user's own list costs a read, and misses count toward the limit.
    let doc = byId.get(id);
    if (!doc && rxDocs.length >= RX_LIST_LIMIT) {
      reads++;
      doc = (await getRxForUser(o.rxId, user._id)) ?? undefined;
    }
    if (!doc) continue;
    past.push({
      orderNumber: o.number,
      orderedAt: o.createdAt.toISOString(),
      itemsLabel: itemsLabel(o.lines),
      rx: option(doc, now),
    });
  }

  const { cod } = paymentOptions({
    payablePaise: cart.totals.payablePaise,
    onlineEnabled: opts.onlineEnabled,
  });
  return {
    cart,
    cartRev,
    addresses,
    rx: {
      needed: rxNeeded(cart.lines),
      saved: rxDocs.map((d) => option(d, now)),
      past,
    },
    payment: {
      onlineEnabled: opts.onlineEnabled,
      codLimitPaise: COD_LIMIT_PAISE,
      cod,
      prepaidTotals: opts.onlineEnabled ? prepaidTotals(cart.totals) : null,
    },
    keyId: opts.onlineEnabled ? getDeps().payments.publicKeyId : null,
  };
}
