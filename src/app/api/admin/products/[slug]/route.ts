import { connection } from "next/server";
import { revalidateCatalogue } from "@/lib/catalogue/revalidate";
import { limitStaff, requireStaff } from "@/server/admin/guard";
import { ProductEditBody, getProductForStaff, updateProduct } from "@/server/catalogue/admin";
import { Slug } from "@/server/catalogue/schema";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import { assertSameOrigin } from "@/server/security/origin";

type Ctx = { params: Promise<{ slug: string }> };

async function slugParam(ctx: Ctx): Promise<string> {
  const parsed = Slug.safeParse((await ctx.params).slug);
  if (!parsed.success) throw new HttpError(400, "invalid_request");
  return parsed.data;
}

/** `GET /api/admin/products/[slug]` (capability `products.edit`): `{ product: StaffProductDetail }`; 404 `not_found`. */
export const GET = withErrors(async (req, ctx: Ctx) => {
  await connection();
  await requireStaff(req, "products.edit");
  const product = await getProductForStaff(await slugParam(ctx));
  if (!product) throw new HttpError(404, "not_found");
  return jsonResponse({ product });
});

const STATUS = {
  not_found: 404,
  stale: 409,
  confirm_required: 409,
  no_change: 409,
  claims_not_allowed: 400,
  last_active_product: 409,
} as const;

/**
 * `PATCH /api/admin/products/[slug]` (capability `products.edit`, Origin checked, 300 staff
 * mutations an hour): edits name, copy, pack, MRP, category or availability (`ProductEditBody`).
 * 200 `{ product }`; 400 `invalid_request`; 404 `not_found`; 409 `stale` (the product changed
 * since `expectedUpdatedAt`), `confirm_required` (an MRP change over 25% without
 * `confirmLargeMrpChange`), `no_change`, `last_active_product` (deactivating or moving the last active
 * product of a live category); 400 `claims_not_allowed` (changed copy makes a banned or
 * therapeutic claim: legal ruling); 401; 403; 429. The catalogue cache is expired only after
 * the commit.
 */
export const PATCH = withErrors(async (req, ctx: Ctx) => {
  assertSameOrigin(req);
  const staff = await requireStaff(req, "products.edit");
  const now = getDeps().now();
  await limitStaff(staff, "mutate", now);
  const slug = await slugParam(ctx);
  const body = await readJson(req, ProductEditBody);
  const res = await updateProduct({ slug, body, staff, now });
  if (!res.ok) throw new HttpError(STATUS[res.error], res.error);
  revalidateCatalogue();
  return jsonResponse({ product: res.row });
});
