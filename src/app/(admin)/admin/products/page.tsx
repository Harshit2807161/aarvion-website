import type { Metadata } from "next";
import { ProductTable } from "@/components/admin/product-table";

export const metadata: Metadata = { title: "Products" };

export default function AdminProductsPage() {
  return <ProductTable />;
}
