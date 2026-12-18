/**
 * The audit trail for the staff admin page (Task D21): one page of audit rows as ids,
 * codes and names. Reads only through `audit-read.ts` (fixed shapes; the guard test forbids any
 * other access to the collection). Rows hold ids and codes, never a customer's phone, email or
 * name: a staff actor shows by display name (the route is admin only), a target by its id and an
 * order number or a product slug, nothing about a person. Server only.
 */
import { z } from "zod";
import { AUDIT_ACTIONS, type AuditAction } from "../audit.ts";
import { listAuditRows, listStaffPaidRows, type AuditRowDoc } from "../audit-read.ts";
import { AUDIT_TARGET_TYPES, HEX_ID, ORDER_NUMBER, recordIdFits } from "../../lib/audit-record.ts";
import { findOrderByNumber, getOrderNumbers } from "../orders/orders.ts";
import { ObjectId } from "mongodb";
import { listStaff } from "./staff.ts";

/**
 * `targetId` is a record id, so it needs its `targetType` (every filtered read then uses the
 * `target_at` index): an order takes its number (or id), a product or category its slug, the
 * rest an ObjectId.
 */
export const AuditFilter = z
  .strictObject({
    action: z.enum(AUDIT_ACTIONS).optional(),
    targetType: z.enum(AUDIT_TARGET_TYPES).optional(),
    targetId: z.string().max(64).optional(),
    // The last row's sort key, `<atMs>.<idHex>` (`next` of the previous page).
    before: z
      .string()
      .regex(/^\d{1,15}\.[0-9a-f]{24}$/)
      .optional(),
  })
  .refine(
    (f) => f.targetId === undefined || (f.targetType && recordIdFits(f.targetType, f.targetId)),
  );
export { AUDIT_TARGET_TYPES };
export type AuditFilter = z.infer<typeof AuditFilter>;

const PAGE = 50;

/** The meta values that are strings, numbers, booleans or null: anything else is dropped. */
function primitives(meta: AuditRowDoc["meta"]): AuditRowView["meta"] {
  return Object.fromEntries(
    Object.entries(meta ?? {}).filter(
      ([, v]) => v === null || ["string", "number", "boolean"].includes(typeof v),
    ),
  );
}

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
 * One page of the trail, newest first, 50 rows. `next` is the cursor to pass as `before` for the
 * following page (the last row's `<atMs>.<idHex>`), null on the last; rows of one instant may
 * span pages, none skipped or repeated.
 */
export async function listAudit(
  f: AuditFilter,
): Promise<{ rows: AuditRowView[]; next: string | null }> {
  const { before, ...rest } = f;
  if (rest.targetType === "order" && rest.targetId && ORDER_NUMBER.test(rest.targetId)) {
    const order = await findOrderByNumber(rest.targetId);
    if (!order) return { rows: [], next: null }; // no such order: nothing is filed under it
    rest.targetId = order._id.toHexString();
  }
  const [ms, idHex] = before?.split(".") ?? [];
  const { rows, more } = await listAuditRows(
    {
      ...rest,
      ...(ms && idHex && { after: { at: new Date(Number(ms)), id: new ObjectId(idHex) } }),
    },
    PAGE,
  );
  const orderIds = rows.filter((r) => r.target?.type === "order" && HEX_ID.test(r.target.id));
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
    // Only the capture's own `placed` row: a rejected-Rx hold written in the same transaction
    // at the same instant stays the system's.
    if (r.action === "order.status" && r.actor.type === "system" && r.meta?.to === "placed") {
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
      meta: primitives(r.meta),
    };
  });
  const last = rows.at(-1);
  return {
    rows: out,
    next: more && last ? `${last.at.getTime()}.${last._id.toHexString()}` : null,
  };
}
