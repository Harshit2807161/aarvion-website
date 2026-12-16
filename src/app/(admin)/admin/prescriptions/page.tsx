import type { Metadata } from "next";
import { RxQueue } from "@/components/admin/rx-queue";

export const metadata: Metadata = { title: "Prescriptions" };

/** The prescription queue. The shell supplies `main#main`; the rows load after hydration, behind the gate. */
export default function AdminPrescriptionsPage() {
  return <RxQueue />;
}
