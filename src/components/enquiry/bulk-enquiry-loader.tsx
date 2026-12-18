"use client";

import { useSearchParams } from "next/navigation";
import { BulkEnquiryForm } from "./bulk-enquiry-form";

/**
 * Reads `?product=<slug>` and gives the form that product's name, so the request starts with it.
 * An unknown slug is ignored. Renders under a leaf Suspense (the page's static shell is the form
 * without a product), so the page stays prerendered.
 */
export function BulkEnquiryLoader({ products }: { products: { slug: string; name: string }[] }) {
  const slug = useSearchParams().get("product");
  const product = products.find((p) => p.slug === slug);
  return <BulkEnquiryForm key={product?.slug ?? ""} product={product} />;
}
