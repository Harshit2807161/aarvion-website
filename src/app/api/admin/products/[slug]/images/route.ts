import { revalidateCatalogue } from "@/lib/catalogue/revalidate";
import { limitStaff, requireStaff } from "@/server/admin/guard";
import { ImagesBody, setProductImages } from "@/server/catalogue/admin";
import { slugParam } from "@/server/catalogue/slug-param";
import { getDeps } from "@/server/deps";
import { HttpError, jsonResponse, readJson, withErrors } from "@/server/http";
import { assertSameOrigin } from "@/server/security/origin";

type Ctx = { params: Promise<{ slug: string }> };

const STATUS = { not_found: 404, stale: 409, invalid_image: 400, image_missing: 400 } as const;

/**
 * `PUT /api/admin/products/[slug]/images` (capability `products.edit`, Origin checked, 300 staff
 * mutations an hour): sets the product's photos (1 to 6), cutout and image source from files
 * uploaded with `POST .../photos` (`ImagesBody`). 200 `{ product }`; 400 `invalid_request`,
 * `invalid_image` (another product's folder, or a cutout among the photos), `image_missing` (not
 * in the file store); 404 `not_found`; 409 `stale`; 401; 403; 429. The catalogue cache is expired
 * only after the commit.
 */
export const PUT = withErrors<[Ctx]>(async (req, ctx) => {
  assertSameOrigin(req);
  const staff = await requireStaff(req, "products.edit");
  const { now, files } = getDeps();
  const at = now();
  await limitStaff(staff, "mutate", at);
  const slug = await slugParam(ctx);
  const body = await readJson(req, ImagesBody);
  const res = await setProductImages({ slug, body, files, staff, now: at });
  if (!res.ok) throw new HttpError(STATUS[res.error], res.error);
  revalidateCatalogue();
  return jsonResponse({ product: res.row });
});
