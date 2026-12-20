import { Suspense, type ReactNode } from "react";
import { AccountPill } from "@/components/auth/account-pill";
import { CART_KNOWN_ID } from "@/components/cart/cart-known";
import { CartPill } from "@/components/cart/cart-pill";
import { CartSyncLoader } from "@/components/cart/cart-sync-loader";
import { HeaderSearch } from "@/components/search/header-search";
import { AnnounceBar } from "@/components/shell/announce-bar";
import { CategoryBar } from "@/components/shell/category-bar";
import { SkipLink } from "@/components/shell/skip-link";
import { StoreFooter } from "@/components/shell/store-footer";
import { StoreHeader } from "@/components/shell/store-header";
import { getCachedCategories, getCachedProducts } from "@/lib/catalogue/cached";

/**
 * The customer chrome around a page: skip link, announcement line, sticky header, category bar,
 * the page, then the store footer. Two places need it: the `(store)` layout, and the root
 * `not-found`, which Next renders for URLs that match no route and which sits outside the
 * `(store)` group. Both call this, so the chrome exists once. It is a function, not a component,
 * so the two callers (and their tests) can await it directly. `onlinePayments` is the checkout's
 * switch for the footer's "Pay with" line (the callers read `onlinePaymentsEnabled()`),
 * `smsOffered` (`smsOffered()`) is whether the header's sign-in dialog offers a phone, and
 * `googleOffered` (`googleSignInOffered()`) whether it offers Google.
 */
export async function withStoreChrome(
  children: ReactNode,
  {
    onlinePayments,
    smsOffered,
    googleOffered,
  }: { onlinePayments?: boolean; smsOffered?: boolean; googleOffered?: boolean } = {},
): Promise<ReactNode> {
  // Read at build time (cached, tagged `catalogue`): the build needs a seeded database.
  const live = (await getCachedCategories()).filter((c) => c.status === "live");
  const products = await getCachedProducts();
  const slugs = products.map((p) => p.slug);
  // Names and Rx flags only (never a price), for the cart drawer's rows not priced yet. Sent as a
  // JSON data block the lazy drawer reads, so no first-load code carries or passes it.
  const known = Object.fromEntries(
    products.map((p) => [p.slug, { name: p.name, rx: p.rxRequired }]),
  );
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
      <AnnounceBar />
      <StoreHeader
        search={<HeaderSearch />}
        account={<AccountPill smsOffered={smsOffered} googleOffered={googleOffered} />}
        cart={<CartPill />}
      />
      <CartSyncLoader slugs={slugs} />
      <script
        id={CART_KNOWN_ID}
        type="application/json"
        // `<` escaped, so a name can never close the script element.
        dangerouslySetInnerHTML={{ __html: JSON.stringify(known).replace(/</g, "\\u003c") }}
      />
      <CategoryBar categories={live} />
      {children}
      <StoreFooter categories={live} onlinePayments={onlinePayments} />
    </>
  );
}
