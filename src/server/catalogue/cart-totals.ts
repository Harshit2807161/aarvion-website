import { PERCENT_OFF, saleUnit } from "./pricing.ts";

// Its own module because first-load code imports pricing.ts, and a lazy cart surface that imported
// cartTotals from there would add it to every page's first-load JS (Turbopack keeps one copy of a
// shared module, with every export any chunk uses). Pure and client-safe, like pricing.ts.

export type CartTotals = {
  packs: number;
  mrpPaise: number;
  /** MRP minus the packs' prices: the store's discount alone, so any other saving is its own field. */
  discountPaise: number;
  /** The discount as a percent of MRP, where the order was sold on one. Stored with an order. */
  discountPercent?: number;
  /** The discount per pack in paise, on orders sold at MRP less a fixed amount. */
  discountPerPackPaise?: number;
  /** The further discount for paying online. Only on a prepaid order; absent reads as 0. */
  prepaidDiscountPaise?: number;
  /** Delivery is free. */
  deliveryPaise: 0;
  /** MRP less both discounts, what the customer is charged: the gateway, refunds, cash and staff views all read this. */
  payablePaise: number;
};

/**
 * Totals for a cart's lines, from each product's current MRP and label. Each line is its
 * `saleUnit` times qty, so the totals can never disagree with a single line's price.
 * Throws RangeError for a product `saleUnit` refuses or a qty that is not a non-negative integer.
 */
export function cartTotals(
  items: readonly { mrpPaise: number; packLabel: string; qty: number }[],
): CartTotals {
  let packs = 0;
  let mrpPaise = 0;
  let payablePaise = 0;
  for (const { qty, ...product } of items) {
    if (!Number.isSafeInteger(qty) || qty < 0) {
      throw new RangeError("qty must be a non-negative integer");
    }
    const unit = saleUnit(product);
    payablePaise += unit.unitPaise * qty;
    mrpPaise += unit.mrpPaise * qty;
    packs += qty;
  }
  return {
    packs,
    mrpPaise,
    discountPaise: mrpPaise - payablePaise,
    discountPercent: PERCENT_OFF,
    deliveryPaise: 0,
    payablePaise,
  };
}

/** The further percent off an order paid online. */
export const PREPAID_PERCENT_OFF = 10;

/**
 * `totals` (the cash-on-delivery ones `cartTotals` gives) for the same cart paid online: 90% of
 * the payable, rounded down to a whole rupee. Computed on the server only; the browser shows what
 * it is sent, and the placement compares.
 */
export function prepaidTotals(totals: CartTotals): CartTotals {
  if (totals.prepaidDiscountPaise !== undefined) throw new RangeError("already prepaid totals");
  const cod = totals.payablePaise;
  const payablePaise = Math.floor((cod * (100 - PREPAID_PERCENT_OFF)) / 10_000) * 100;
  return { ...totals, prepaidDiscountPaise: cod - payablePaise, payablePaise };
}
