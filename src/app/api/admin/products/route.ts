import { connection } from "next/server";
import { requireStaff } from "@/server/admin/guard";
import { ProductListQuery, listProductsForStaff } from "@/server/catalogue/admin";
import { HttpError, jsonResponse, withErrors } from "@/server/http";

/**
 * `GET /api/admin/products?needsPhotoSwap=1&category=<slug>&active=0|1` (capability
 * `products.edit`): every product, inactive ones included, as `{ products: StaffProductRow[] }`.
 * 400 `invalid_request` for an unknown filter or value; 401; 403.
 */
export const GET = withErrors(async (req) => {
  await connection();
  await requireStaff(req, "products.edit");
  const query = ProductListQuery.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!query.success) throw new HttpError(400, "invalid_request");
  return jsonResponse({ products: await listProductsForStaff(query.data) });
});
