import type { Metadata } from "next";
import { ADMIN_COPY } from "@/components/admin/admin-copy";
import { EnquiriesPanel } from "@/components/admin/enquiries-panel";

export const metadata: Metadata = { title: "Enquiries" };

/** Bulk-order enquiries (B1 part 2). Rows load after hydration, behind the gate; each read is audited. */
export default function AdminEnquiriesPage() {
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{ADMIN_COPY.enquiries.title}</h1>
          <p>{ADMIN_COPY.enquiries.sub}</p>
        </div>
      </div>
      <EnquiriesPanel />
    </>
  );
}
