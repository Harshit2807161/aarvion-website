import type { Metadata } from "next";
import { CHECKOUT_COPY as C } from "@/components/checkout/checkout-copy";
import { CheckoutPage } from "@/components/checkout/checkout-page";
import { OperateShell } from "@/components/shell/operate-shell";
import { ROUTES } from "@/config/routes";

export const metadata: Metadata = { title: C.title, robots: { index: false } };

/**
 * The progress rail as the server renders it: step 1 current, every button locked (a locked step
 * is no tab stop). The steps can be reached only once `CheckoutPage` wires them.
 */
function Rail() {
  return (
    <ol className="prog" aria-label={C.railLabel}>
      {C.rail.map((label, i) => (
        <li key={label} className={i === 0 ? "prog-item is-current" : "prog-item"} data-prog={i + 1}>
          <button
            className="prog-step"
            type="button"
            data-goto={i + 1}
            disabled
            aria-current={i === 0 ? "step" : undefined}
          >
            <span className="prog-dot">{i + 1}</span>
            <span className="prog-label">{label}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}

/**
 * /checkout: a static shell (the band with its rail, the sheet). The customer's cart, addresses
 * and prescriptions are per-user, so they load on the client after hydration (`CheckoutPage`);
 * the page never reads the session or any cart on the server.
 */
export default function CheckoutRoute() {
  return (
    <OperateShell title={C.title} back={{ href: ROUTES.cart, label: C.back }} extra={<Rail />}>
      <CheckoutPage />
    </OperateShell>
  );
}
