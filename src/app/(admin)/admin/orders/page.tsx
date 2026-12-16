import type { Metadata } from "next";
import { Suspense } from "react";
import { OrderTable } from "@/components/admin/order-table";

export const metadata: Metadata = { title: "Orders" };

/** The staff order list. The shell supplies `main#main`; the rows load after hydration, behind the gate. */
export default function AdminOrdersPage() {
  return (
    <Suspense>
      <OrderTable />
    </Suspense>
  );
}
