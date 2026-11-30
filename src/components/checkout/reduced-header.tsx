import { Icon } from "@/components/base/icon";
import { Brand } from "@/components/shell/brand";
import { CHECKOUT_COPY } from "./checkout-copy";

/**
 * The checkout's header (prototype checkout.html): the logo, a home link, and "Secure checkout".
 * No search, announcement line, category bar, account or cart: nothing to leave the order for.
 * It is not sticky-stuck, so it needs none of `StoreHeader`'s observer and stays a server component.
 */
export function ReducedHeader() {
  return (
    <header className="store-head store-head--reduced">
      <div className="wrap sh-row">
        <Brand placement="header" />
        <p className="sh-secure">
          <Icon name="shield" />
          <span>{CHECKOUT_COPY.secure}</span>
        </p>
      </div>
    </header>
  );
}
