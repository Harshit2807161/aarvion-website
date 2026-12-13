import { ObjectId } from "mongodb";
import { connection } from "next/server";
import { limitStaff, requireStaff } from "@/server/admin/guard";
import { appendAudit } from "@/server/audit";
import { getDeps } from "@/server/deps";
import { HttpError, withErrors } from "@/server/http";
import { RX_MAX_BYTES } from "@/server/prescriptions/file-check";
import { getRxById } from "@/server/prescriptions/prescriptions";

const OBJECT_ID = /^[0-9a-f]{24}$/;

/**
 * `GET /api/admin/prescriptions/[id]/file` (capability `rx.file`: pharmacist and admin): the same
 * safe stream as the customer's route (`/api/prescriptions/[id]/file`), for any customer's
 * prescription. Every miss (a malformed id, no record, no stored file) is one 404 `not_found`
 * with no audit row. A served file is audited first (`rx.view`, `meta.via "admin"`, the staff
 * actor): if that write fails the request fails and no bytes are sent. The type comes from the
 * stored record; the headers keep the file from being cached, sniffed, scripted or embedded
 * elsewhere (the header table's `rxFile` class covers this path too). Staff sessions get no
 * refresh header. 600 reads an hour per staff user (`rx-file:staff:<id>`).
 */
export const GET = withErrors(async (req, { params }: { params: Promise<{ id: string }> }) => {
  await connection();
  const staff = await requireStaff(req, "rx.file");
  const now = getDeps().now();
  await limitStaff(staff, "file", now);

  const { id } = await params;
  const rx = OBJECT_ID.test(id) ? await getRxById(new ObjectId(id)) : null;
  const file = rx ? await getDeps().files.get(rx.file.key, { maxBytes: RX_MAX_BYTES }) : null;
  if (!rx || !file) throw new HttpError(404, "not_found");

  await appendAudit({
    at: now,
    action: "rx.view",
    actor: staff.actor,
    target: { type: "prescription", id },
    meta: { via: "admin" },
  });
  const ext = rx.file.contentType === "application/pdf" ? "pdf" : "webp";
  const headers = new Headers({
    "Content-Type": rx.file.contentType,
    "Content-Length": String(file.body.byteLength),
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self'",
    "Content-Disposition": `inline; filename="prescription.${ext}"`,
    "Cross-Origin-Resource-Policy": "same-origin",
    "Referrer-Policy": "no-referrer",
  });
  return new Response(Buffer.from(file.body), { status: 200, headers });
});

/** Next would answer HEAD from GET and write an `rx.view` row for no bytes: refuse it. */
export function HEAD(): Response {
  return new Response(null, {
    status: 405,
    headers: { Allow: "GET", "Cache-Control": "no-store" },
  });
}
