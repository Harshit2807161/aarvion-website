"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { BulkEnquiryForm } from "./bulk-enquiry-form";

/** The only part that waits for the client: `useSearchParams` in a prerendered page. */
function ProductParam({ onSlug }: { onSlug: (slug: string | null) => void }) {
  const slug = useSearchParams().get("product");
  useEffect(() => onSlug(slug), [slug, onSlug]);
  return null;
}

/**
 * Reads `?product=<slug>` and gives the form that product's name, so the request starts with it.
 * An unknown slug is ignored. The form itself is prerendered and hydrated in place, never swapped
 * for a client-rendered copy, so text typed before the page is ready stays.
 */
export function BulkEnquiryLoader({ products }: { products: { slug: string; name: string }[] }) {
  const [slug, setSlug] = useState<string | null>(null);
  return (
    <>
      <Suspense fallback={null}>
        <ProductParam onSlug={setSlug} />
      </Suspense>
      <BulkEnquiryForm product={products.find((p) => p.slug === slug)} />
    </>
  );
}
