import type { Metadata } from "next";
import { Suspense } from "react";
import { RxReview } from "@/components/admin/rx-review";

export const metadata: Metadata = { title: "Prescription" };

/**
 * One prescription's review. `RxReview` reads the id with `useParams()` after hydration, inside a
 * leaf Suspense (like the store's order page), so the page itself holds no patient data.
 */
export default function AdminPrescriptionPage() {
  return (
    <Suspense fallback={<p role="status">Loading the prescription…</p>}>
      <RxReview />
    </Suspense>
  );
}
