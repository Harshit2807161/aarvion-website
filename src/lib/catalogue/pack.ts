import { packText, stripsPerPack } from "@/server/catalogue/pricing";

// Its own module, not display.ts: the header search imports that one on every page's first load,
// and the pricing module must not follow it there (the first-load JS budgets).

const NBSP = "\u00a0";

/**
 * The pack line, what one pack we sell holds: several strips as "Pack of 3 strips (30 tablets)", a
 * liquid with its bottle ("10 ml bottle"). A number keeps its unit on one line. `strips` is for an
 * order line, which keeps the strips it was sold with.
 */
export function packDisplay(
  { packLabel }: { packLabel: string },
  strips = stripsPerPack(packLabel),
): string {
  if (/ ml$/i.test(packLabel)) return keepUnits(`${packLabel} bottle`);
  return keepUnits(packText(packLabel, strips));
}

/** A no-break space between a number and the word after it. */
export function keepUnits(text: string): string {
  return text.replace(/(\d) (?=[A-Za-zµ%])/g, `$1${NBSP}`);
}
