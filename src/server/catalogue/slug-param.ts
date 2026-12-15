import { HttpError } from "../http.ts";
import { Slug } from "./schema.ts";

/** The `[slug]` of an admin or media route: a valid `Slug`, else 400 `invalid_request`. */
export async function slugParam(ctx: { params: Promise<{ slug: string }> }): Promise<string> {
  const parsed = Slug.safeParse((await ctx.params).slug);
  if (!parsed.success) throw new HttpError(400, "invalid_request");
  return parsed.data;
}
