import type { Metadata } from "next";
import { StaffPage } from "@/components/admin/staff-page";

export const metadata: Metadata = { title: "Staff" };

/** The staff list and the audit trail, read only. The shell supplies `main#main`; rows load after hydration, behind the gate. */
export default function AdminStaffPage() {
  return <StaffPage />;
}
