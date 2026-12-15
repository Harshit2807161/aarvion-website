import { connection } from "next/server";
import { requireStaff } from "@/server/admin/guard";
import { listOpenMismatches } from "@/server/admin/queues";
import { jsonResponse, withErrors } from "@/server/http";

/**
 * `GET /api/admin/queues/mismatches` (cap `queues.act`: operations and admin): 200 `{ rows, truncated }`,
 * the captured payments no order could take (`MismatchRow`, oldest first, at most 500, `truncated` when more are open; ids and
 * paise only, no customer detail); 401; 403. Reads write nothing.
 */
export const GET = withErrors(async (req: Request) => {
  await connection();
  await requireStaff(req, "queues.act");
  return jsonResponse(await listOpenMismatches());
});
