/**
 * What one pack we sell holds and costs. A product's MRP and label are per strip or bottle, as on
 * the pack; `saleUnit` is the one place they become a price, and it is derived, never stored
 * (an order freezes its result). Pure and client-safe.
 */
const MRP_DISCOUNT_PAISE = 2000;
export const MIN_MRP_PAISE = 2100;
/** MRP assumed when a pack's MRP is unknown: Rs 404. */
export const DEFAULT_MRP_PAISE = 40400;
/** A medicine in strips is sold in at least this many tablets or capsules. */
const MIN_COUNT = 30;

/** A label read: `count` tablets or capsules in a strip, and the strips that reach the minimum. */
export type Pack = { strips: number; count: number; noun: string };

/**
 * "Strip of N tablets" (or capsules) needs ceil(30 / N) strips; any other label (a bottle, drops)
 * is sold singly, with `count` 0. `null`: the label names a strip but not in that form, so the
 * minimum is unknown and nothing may save or sell it.
 */
export function readPack(packLabel: string): Pack | null {
  const m = /^strip of ([1-9]\d{0,2}) (tablets|capsules)$/i.exec(packLabel);
  if (!m) return /strip/i.test(packLabel) ? null : { strips: 1, count: 0, noun: "" };
  const count = Number(m[1]);
  return { strips: Math.ceil(MIN_COUNT / count), count, noun: m[2]!.toLowerCase() };
}

/** The strips in one pack we sell of this label. One until the 30-tablet minimum is switched on. */
export function stripsPerPack(packLabel: string): number {
  if (!readPack(packLabel)) throw new RangeError("pack label names a strip but cannot be read");
  return 1;
}

/** One pack as sold: its strips (or 1 bottle), the MRP of all of it, and our price for all of it. */
export type SaleUnit = { stripsPerPack: number; mrpPaise: number; unitPaise: number };

export function saleUnit(p: { mrpPaise: number; packLabel: string }): SaleUnit {
  if (!Number.isSafeInteger(p.mrpPaise) || p.mrpPaise < MIN_MRP_PAISE) {
    throw new RangeError(`MRP must be a safe integer of at least ${MIN_MRP_PAISE} paise`);
  }
  const strips = stripsPerPack(p.packLabel);
  const mrpPaise = p.mrpPaise * strips;
  return { stripsPerPack: strips, mrpPaise, unitPaise: mrpPaise - MRP_DISCOUNT_PAISE };
}

/** What one pack holds: "Pack of 3 strips (30 tablets)", or the label when it is a single one. */
export function packText(packLabel: string, strips: number): string {
  if (strips === 1) return packLabel;
  const pack = readPack(packLabel);
  const total = pack?.count ? ` (${strips * pack.count} ${pack.noun})` : "";
  return `Pack of ${strips} strips${total}`;
}

/**
 * The "% off" tag: how much of the MRP the Rs 20 discount is, as a whole percent. Floored,
 * never rounded, so the tag can never promise more than the shopper saves (MRP Rs 408 saves
 * 4.9% and shows 4%).
 */
export function percentOff(mrpPaise: number): number {
  return Math.floor((MRP_DISCOUNT_PAISE * 100) / mrpPaise);
}

// Cart totals live in cart-totals.ts (import them from there, not through here): the lazy cart
// surfaces use them, and first-load code (the header search's prices) imports this module.
