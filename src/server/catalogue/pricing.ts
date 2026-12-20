/**
 * What one pack we sell holds and costs. A product's MRP and label are per strip or bottle, as on
 * the pack; `saleUnit` is the one place they become a price, and it is derived, never stored
 * (an order freezes its result). Pure and client-safe.
 */
/** The store's flat discount, as the tag says it ("30% off"). */
export const PERCENT_OFF = 30;
export const MIN_MRP_PAISE = 2100;
/** MRP assumed when a pack's MRP is unknown: Rs 404. */
export const DEFAULT_MRP_PAISE = 40400;
/** A medicine in strips is sold in at least this many tablets or capsules. */
const MIN_COUNT = 30;

/** A label read: `count` tablets or capsules in a strip, and the strips that reach the minimum. */
export type Pack = { strips: number; count: number; noun: string };

/**
 * "Strip of N tablets" (or capsules) needs ceil(30 / N) strips; a known single ("10 ml", "2.5 ml",
 * "Bottle of 30 tablets") has `count` 0. `null`: any other label, so the minimum is unknown and
 * nothing may save or sell it. "10 tablets" must never pass for a single.
 */
export function readPack(packLabel: string): Pack | null {
  const m = /^strip of ([1-9]\d{0,2}) (tablets|capsules)$/i.exec(packLabel);
  const single =
    /^(([1-9]\d{0,3}(\.\d{1,2})?|0\.\d?[1-9]) (ml|g)|bottle of [1-9]\d{0,2} (tablets|capsules))$/i;
  if (!m) return single.test(packLabel) ? { strips: 1, count: 0, noun: "" } : null;
  const count = Number(m[1]);
  return { strips: Math.ceil(MIN_COUNT / count), count, noun: m[2]!.toLowerCase() };
}

/** The strips in one pack we sell of this label; 1 for a bottle. */
export function stripsPerPack(packLabel: string): number {
  const pack = readPack(packLabel);
  if (!pack) throw new RangeError("pack label cannot be read");
  return pack.strips;
}

/** One pack as sold: its strips (or 1 bottle), the MRP of all of it, and our price for all of it. */
export type SaleUnit = { stripsPerPack: number; mrpPaise: number; unitPaise: number };

/**
 * The price is 70% of the pack's MRP, rounded down to a whole rupee once, on the whole pack: never
 * more than 70%, so "30% off" never promises more than the shopper saves.
 */
export function saleUnit(p: { mrpPaise: number; packLabel: string }): SaleUnit {
  if (!Number.isSafeInteger(p.mrpPaise) || p.mrpPaise < MIN_MRP_PAISE) {
    throw new RangeError(`MRP must be a safe integer of at least ${MIN_MRP_PAISE} paise`);
  }
  const strips = stripsPerPack(p.packLabel);
  const mrpPaise = p.mrpPaise * strips;
  // Integer arithmetic until the one division: 0.7 is not exact in floating point.
  const unitPaise = Math.floor((mrpPaise * (100 - PERCENT_OFF)) / 10_000) * 100;
  return { stripsPerPack: strips, mrpPaise, unitPaise };
}

/** What one pack holds: "Pack of 3 strips (30 tablets)", or the label when it is a single one. */
export function packText(packLabel: string, strips: number): string {
  if (strips === 1) return packLabel;
  const pack = readPack(packLabel);
  const total = pack?.count ? ` (${strips * pack.count} ${pack.noun})` : "";
  return `Pack of ${strips} strips${total}`;
}

// Cart totals live in cart-totals.ts (import them from there, not through here): the lazy cart
// surfaces use them, and first-load code (the header search's prices) imports this module.
