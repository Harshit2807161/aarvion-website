import { HttpError } from "../http.ts";
import { Slug } from "./schema.ts";

/**
 * The `[slug]` of the product routes under `/api/admin/products/[slug]` (read, edit, photos and
 * images): a valid `Slug`, else 400 `invalid_request`. The category route has its own (a slug
 * from the fixed category list); the public media route and the cart route do not use this.
 */
export async function slugParam(ctx: { params: Promise<{ slug: string }> }): Promise<string> {
  const parsed = Slug.safeParse((await ctx.params).slug);
  if (!parsed.success) throw new HttpError(400, "invalid_request");
  return parsed.data;
}
