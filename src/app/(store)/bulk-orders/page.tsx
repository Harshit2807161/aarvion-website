import type { Metadata } from "next";
import { BulkEnquiryLoader } from "@/components/enquiry/bulk-enquiry-loader";
import { ENQUIRY_COPY as C } from "@/components/enquiry/enquiry-copy";
import { OperateShell } from "@/components/shell/operate-shell";
import { getCachedProducts } from "@/lib/catalogue/cached";

export const metadata: Metadata = { title: C.title, description: C.sub };

/**
 * /bulk-orders (B1): the bulk-order enquiry form in the store shell. Prerendered: the product list
 * comes from the cached catalogue, and `?product=` is read on the client behind a leaf Suspense, beside the form.
 */
export default async function BulkOrdersPage() {
  const products = (await getCachedProducts()).map((p) => ({ slug: p.slug, name: p.name }));
  return (
    <OperateShell title={C.title} sub={C.sub}>
      <BulkEnquiryLoader products={products} />
    </OperateShell>
  );
}
