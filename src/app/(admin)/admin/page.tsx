import type { Metadata } from "next";
import { ADMIN_COPY } from "@/components/admin/admin-copy";

export const metadata: Metadata = { title: "Dashboard" };

/** The dashboard's frame; D15 fills in the counts. The shell supplies `main#main`. */
export default function AdminDashboardPage() {
  return (
    <div className="page-head">
      <div>
        <h1>Dashboard</h1>
        <p>{ADMIN_COPY.dashboardSub}</p>
      </div>
    </div>
  );
}
