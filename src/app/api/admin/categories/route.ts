import { connection } from "next/server";
import { requireStaff } from "@/server/admin/guard";
import { listCategoriesForStaff } from "@/server/catalogue/admin";
import { jsonResponse, withErrors } from "@/server/http";

/**
 * `GET /api/admin/categories` (capability `products.edit`): every category, `hidden` and
 * `coming_soon` ones included, in shelf order, as `{ categories: Category[] }`. The products
 * pages build their therapy-area filter and the category panel from it. 401; 403.
 */
export const GET = withErrors(async (req) => {
  await connection();
  await requireStaff(req, "products.edit");
  return jsonResponse({ categories: await listCategoriesForStaff() });
});
