import type { Metadata } from "next";
import { AccountShell } from "@/components/account/account-shell";
import { RxPageLoader } from "@/components/rx/rx-page-loader";

export const metadata: Metadata = { title: "Prescriptions", robots: { index: false } };

/**
 * /account/prescriptions: a static shell (the band, the account rail and the sheet). The shopper's prescriptions
 * and the upload form are client-only, behind the loader's leaf Suspense; the page never reads
 * the session or any prescription on the server.
 */
export default function PrescriptionsPage() {
  return (
    <AccountShell current="prescriptions">
      <RxPageLoader />
    </AccountShell>
  );
}
