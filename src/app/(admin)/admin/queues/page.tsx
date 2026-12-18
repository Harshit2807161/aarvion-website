import type { Metadata } from "next";
import { Queues } from "@/components/admin/queues";

export const metadata: Metadata = { title: "Queues" };

/** The staff queues. The shell supplies `main#main`; the lists load after hydration, behind the gate. */
export default function AdminQueuesPage() {
  return <Queues />;
}
