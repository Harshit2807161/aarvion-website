import { connection } from "next/server";
import { revalidateCatalogue } from "@/lib/catalogue/revalidate";
import { limitStaff, requireStaff } from "@/server/admin/guard";
import {
  ProductCreateBody,
  ProductListQuery,
  createProduct,
  listProductsForStaff,
} from "@/server/catalogue/admin";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import { assertSameOrigin } from "@/server/security/origin";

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

const STATUS = {
  slug_taken: 409,
  image_missing: 400,
  invalid_image: 400,
  rx_rule: 400,
  claims_not_allowed: 400,
  pack_unreadable: 400,
} as const;

/**
 * `POST /api/admin/products` (capability `products.edit`, Origin checked, 300 staff mutations an
 * hour): adds a product, always inactive (`ProductCreateBody`; upload its photos first with
 * `POST /api/admin/products/[slug]/photos`). 201 `{ product }`; 400 `invalid_request`,
 * `image_missing`, `invalid_image`, `rx_rule` (Schedule H or H1 without `rxRequired`),
 * `claims_not_allowed`, `pack_unreadable`; 409 `slug_taken`; 401; 403; 429. The catalogue cache is expired only
 * after the commit.
 */
export const POST = withErrors(async (req) => {
  assertSameOrigin(req);
  const staff = await requireStaff(req, "products.edit");
  const { now, files } = getDeps();
  const at = now();
  await limitStaff(staff, "mutate", at);
  const body = await readJson(req, ProductCreateBody);
  const res = await createProduct({ body, files, staff, now: at });
  if (!res.ok) throw new HttpError(STATUS[res.error], res.error);
  revalidateCatalogue();
  return jsonResponse({ product: res.row }, { status: 201 });
});
