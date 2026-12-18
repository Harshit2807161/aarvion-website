import type { Metadata } from "next";
import { Suspense } from "react";
import { ProductTable } from "@/components/admin/product-table";

export const metadata: Metadata = { title: "Products" };

export default function AdminProductsPage() {
  return (
    <Suspense>
      <ProductTable />
    </Suspense>
  );
}
