import type { Metadata } from "next";
import { Dashboard } from "@/components/admin/dashboard";

export const metadata: Metadata = { title: "Dashboard" };

/** The dashboard. The shell supplies `main#main`; the counts load after hydration, behind the gate. */
export default function AdminDashboardPage() {
  return <Dashboard />;
}
