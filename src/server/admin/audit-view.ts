/**
 * The audit trail for the staff admin page (Task D21): one page of audit rows as ids,
 * codes and names. Reads only through `audit-read.ts` (fixed shapes; the guard test forbids any
 * other access to the collection). Rows hold ids and codes, never a customer's phone, email or
 * name: a staff actor shows by display name (the route is admin only), a target by its id and an
 * order number or a product slug, nothing about a person. Server only.
 */
import { z } from "zod";
import { AUDIT_ACTIONS, type AuditAction } from "../audit.ts";
import { listAuditRows, listStaffPaidRows } from "../audit-read.ts";
import { getOrderNumbers } from "../orders/orders.ts";
import { ObjectId } from "mongodb";
import { listStaff } from "./staff.ts";

export const AUDIT_TARGET_TYPES = [
  "order",
  "prescription",
  "product",
  "category",
  "user",
  "notification",
] as const;

export const AuditFilter = z.strictObject({
  action: z.enum(AUDIT_ACTIONS).optional(),
  targetType: z.enum(AUDIT_TARGET_TYPES).optional(),
  targetId: z.string().max(64).optional(),
  before: z.iso.datetime().optional(),
});
export type AuditFilter = z.infer<typeof AuditFilter>;

const PAGE = 50;

export type AuditActor = { name: string | null; role: string } | "system";

export type AuditRowView = {
  /** The row's own id, for a list key. */
  id: string;
  at: string;
  action: AuditAction;
  actor: AuditActor;
  /**
   * Set when the actor was read from another row of the same event: a staff capture writes its
   * `order.status` row as the system and the `payment.paid` row as the staff member, so the first
   * shows the second's person.
   */
  via?: "payment.paid";
  /** `label` is an order number or a product or category slug; never a person's name. */
  target: { type: string; id: string; label: string | null };
  meta: Record<string, string | number | boolean | null>;
};

/**
 * One page of the trail, newest first, 50 rows. `next` is the time to pass as `before` for the
 * following page, null on the last. Every row of one instant arrives together, so none is skipped.
 */
export async function listAudit(
  f: AuditFilter,
): Promise<{ rows: AuditRowView[]; next: string | null }> {
  const { before, ...rest } = f;
  const { rows, more } = await listAuditRows(
    { ...rest, ...(before && { before: new Date(before) }) },
    PAGE,
  );
  const orderIds = rows.filter(
    (r) => r.target?.type === "order" && /^[0-9a-f]{24}$/.test(r.target.id),
  );
  const [numbers, staff, paid] = await Promise.all([
    getOrderNumbers(orderIds.map((r) => new ObjectId(r.target!.id))),
    listStaff(),
    listStaffPaidRows(
      rows
        .filter((r) => r.action === "order.status" && r.actor.type === "system")
        .map((r) => r.target?.id)
        .filter((id): id is string => id !== undefined),
    ),
  ]);
  const names = new Map(staff.map((s) => [s.id, s.displayName]));
  const named = (a: { userId: ObjectId; role: string }): AuditActor => ({
    name: names.get(a.userId.toHexString()) ?? null,
    role: a.role,
  });

  const out = rows.map((r): AuditRowView => {
    const id = r.target?.id;
    let actor: AuditActor = r.actor.type === "user" ? named(r.actor) : "system";
    let via: AuditRowView["via"];
    if (r.action === "order.status" && r.actor.type === "system") {
      const pair = paid.find(
        (p) => p.orderId === id && p.at.getTime() === r.at.getTime() && p.actor.type === "user",
      );
      if (pair && pair.actor.type === "user") {
        actor = named(pair.actor);
        via = "payment.paid";
      }
    }
    return {
      id: r._id.toHexString(),
      at: r.at.toISOString(),
      action: r.action,
      actor,
      ...(via && { via }),
      target: {
        type: r.target?.type ?? "",
        id: id ?? "",
        label:
          r.target?.type === "order" && id
            ? (numbers.get(id) ?? null)
            : r.target?.type === "product" || r.target?.type === "category"
              ? (id ?? null)
              : null,
      },
      meta: r.meta ?? {},
    };
  });
  return { rows: out, next: more && out.length > 0 ? out[out.length - 1]!.at : null };
}
