import { packText, stripsPerPack } from "@/server/catalogue/pricing";
import type { PublicProduct } from "@/server/catalogue/queries";

// Its own module, not display.ts: the header search imports that one on every page's first load,
// and the pricing module must not follow it there (the first-load JS budgets).

const NBSP = "\u00a0";

/**
 * The pack line, what one pack we sell holds: several strips as "Pack of 3 strips (30 tablets)",
 * eye drops with their bottle ("10 ml bottle"). A number keeps its unit on one line.
 */
export function packDisplay(p: Pick<PublicProduct, "packLabel" | "dosageForm">): string {
  if (p.dosageForm === "Eye drops") return keepUnits(`${p.packLabel} bottle`);
  return keepUnits(packText(p.packLabel, stripsPerPack(p.packLabel)));
}

/** A no-break space between a number and the word after it. */
export function keepUnits(text: string): string {
  return text.replace(/(\d) (?=[A-Za-zµ%])/g, `$1${NBSP}`);
}
