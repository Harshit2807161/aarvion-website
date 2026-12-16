import type { Metadata } from "next";
import { ProductTable } from "@/components/admin/product-table";

export const metadata: Metadata = { title: "Products" };

/** The staff products page. The shell supplies `main#main`; the rows load after hydration, behind the gate. */
export default function AdminProductsPage() {
  return <ProductTable />;
}
