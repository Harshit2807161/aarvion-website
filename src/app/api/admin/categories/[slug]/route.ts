import { revalidateCatalogue } from "@/lib/catalogue/revalidate";
import { limitStaff, requireStaff } from "@/server/admin/guard";
import { CategoryEditBody, updateCategory } from "@/server/catalogue/admin";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import { assertSameOrigin } from "@/server/security/origin";

const STATUS = { not_found: 404, no_change: 409 } as const;

/**
 * `PATCH /api/admin/categories/[slug]` (capability `products.edit`, Origin checked, 300 staff
 * mutations an hour): renames a category or sets its status (`CategoryEditBody`). 200
 * `{ category }`; 400 `invalid_request`; 404 `not_found`; 409 `no_change`; 401; 403; 429. The
 * catalogue cache is expired only after the commit.
 */
export const PATCH = withErrors(async (req, ctx: { params: Promise<{ slug: string }> }) => {
  assertSameOrigin(req);
  const staff = await requireStaff(req, "products.edit");
  const now = getDeps().now();
  await limitStaff(staff, "mutate", now);
  const slug = (await ctx.params).slug;
  const body = await readJson(req, CategoryEditBody);
  const res = await updateCategory({ slug, body, staff, now });
  if (!res.ok) throw new HttpError(STATUS[res.error], res.error);
  revalidateCatalogue();
  return jsonResponse({ category: res.category });
});
