import type { Metadata } from "next";
import { AccountShell } from "@/components/account/account-shell";
import { AddressesLoader } from "@/components/account/addresses-loader";

export const metadata: Metadata = { title: "Addresses", robots: { index: false } };

/**
 * /account/addresses: a static shell (the band, the account rail and the sheet). The address book
 * is client-only, behind the loader's leaf Suspense; the page never reads the session or any
 * address on the server.
 */
export default function AccountAddressesPage() {
  return (
    <AccountShell current="addresses">
      <AddressesLoader />
    </AccountShell>
  );
}
