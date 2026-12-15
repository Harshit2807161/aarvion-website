import { z } from "zod";
import { revalidateCatalogue } from "@/lib/catalogue/revalidate";
import { limitStaff, requireStaff } from "@/server/admin/guard";
import { CategoryEditBody, updateCategory } from "@/server/catalogue/admin";
import { CATEGORY_SLUGS, type CategorySlug } from "@/server/catalogue/schema";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import { assertSameOrigin } from "@/server/security/origin";

type Ctx = { params: Promise<{ slug: string }> };
const STATUS = {
  not_found: 404,
  no_change: 409,
  no_active_products: 400,
  claims_not_allowed: 400,
} as const;

async function slugParam(ctx: Ctx): Promise<CategorySlug> {
  const parsed = z.enum(CATEGORY_SLUGS).safeParse((await ctx.params).slug);
  if (!parsed.success) throw new HttpError(400, "invalid_request");
  return parsed.data;
}

/**
 * `PATCH /api/admin/categories/[slug]` (capability `products.edit`, Origin checked, 300 staff
 * mutations an hour): renames a category or sets its status (`CategoryEditBody`). 200
 * `{ category }`; 400 `invalid_request` (also a malformed slug), `no_active_products` (a category
 * cannot go `live` with no active product), `claims_not_allowed` (the new name makes a banned or
 * therapeutic claim); an unknown category slug is also 400; 404 `not_found` (a listed category
 * missing from the database); 409 `no_change`; 401; 403; 429. The
 * catalogue cache is expired only after the commit.
 */
export const PATCH = withErrors(async (req, ctx: Ctx) => {
  assertSameOrigin(req);
  const staff = await requireStaff(req, "products.edit");
  const now = getDeps().now();
  await limitStaff(staff, "mutate", now);
  const slug = await slugParam(ctx);
  const body = await readJson(req, CategoryEditBody);
  const res = await updateCategory({ slug, body, staff, now });
  if (!res.ok) throw new HttpError(STATUS[res.error], res.error);
  revalidateCatalogue();
  return jsonResponse({ category: res.category });
});
