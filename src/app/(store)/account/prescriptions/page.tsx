import type { Metadata } from "next";
import { RX_PAGE_COPY } from "@/components/rx/rx-page-copy";
import { RxPageLoader } from "@/components/rx/rx-page-loader";
import { OperateShell } from "@/components/shell/operate-shell";

export const metadata: Metadata = { title: "Prescriptions", robots: { index: false } };

/**
 * /account/prescriptions: a static shell (the band and the sheet). The shopper's prescriptions
 * and the upload form are client-only, behind the loader's leaf Suspense; the page never reads
 * the session or any prescription on the server.
 */
export default function PrescriptionsPage() {
  return (
    <OperateShell title={RX_PAGE_COPY.title} sub={RX_PAGE_COPY.sub}>
      <RxPageLoader />
    </OperateShell>
  );
}
