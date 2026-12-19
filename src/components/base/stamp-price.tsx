import { cx } from "@/lib/cx";
import { PERCENT_OFF, saleUnit } from "@/server/catalogue/pricing";
import { Rupees } from "./rupees";

/** A product's MRP per strip or bottle and its label, which together give the pack it is sold in. */
type Priced = { mrpPaise: number; packLabel: string };

/**
 * The dot-matrix price: the struck MRP, the store's % off, and our price below, all for one pack
 * as sold. Takes the product's own MRP and label; the pack, the price and the % always come from
 * pricing.ts (src/lib/price-source.test.ts keeps UI code from re-deriving them). Throws RangeError
 * for a product that cannot carry a price.
 */
export function StampPrice({ className, ...product }: Priced & { className?: string }) {
  const { mrpPaise, unitPaise } = saleUnit(product);
  return (
    <p className={cx("stamp", className)}>
      <span className="stamp-top">
        <s className="stamp-mrp">
          <span className="dm">
            MRP <Rupees paise={mrpPaise} />
          </span>
        </s>
        <span className="off">
          <span className="sr-only">, </span>
          {PERCENT_OFF}% off
        </span>
      </span>
      <span className="stamp-price">
        <span className="sr-only">, our price </span>
        <span className="dm">
          <Rupees paise={unitPaise} />
        </span>
      </span>
    </p>
  );
}

/** Compact solid-mono price for lists and the cart: struck MRP, then the price. */
export function PriceInline(product: Priced) {
  const { mrpPaise, unitPaise } = saleUnit(product);
  return (
    <span className="price-inline">
      <s>
        MRP <Rupees paise={mrpPaise} />
      </s>
      <span className="sr-only">, our price </span>
      <b>
        <Rupees paise={unitPaise} />
      </b>
    </span>
  );
}
