import { Suspense } from "react";
import { ReducedHeader } from "@/components/checkout/reduced-header";
import { SkipLink } from "@/components/shell/skip-link";
import { StoreFooter } from "@/components/shell/store-footer";
import { getCachedCategories } from "@/lib/catalogue/cached";
import { onlinePaymentsOffered } from "@/server/orders/payments-config";

/**
 * Layout for /checkout: the reduced header ("Secure checkout") and the full store footer (the
 * legal facts show on every page). No announcement line, category bar, search or cart drawer.
 * It is mounted here, not in the root layout, like `(store)`.
 */
export default async function CheckoutLayout({ children }: { children: React.ReactNode }) {
  const live = (await getCachedCategories()).filter((c) => c.status === "live");
  return (
    <>
      {/* usePathname suspends for a slug that was not prerendered; the fallback is the same link */}
      <Suspense
        fallback={
          <a className="skip" href="#main">
            Skip to content
          </a>
        }
      >
        <SkipLink />
      </Suspense>
      <ReducedHeader />
      {children}
      <StoreFooter categories={live} onlinePayments={onlinePaymentsOffered()} />
    </>
  );
}
