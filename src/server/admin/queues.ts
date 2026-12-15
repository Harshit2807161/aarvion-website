/**
 * The staff payment queues (Phase D, Task D8): payment mismatches here, the blocked unpaid
 * checks and the blocked refunds below. Money moves only through `executeRefund` and
 * `capturePayment`; this file writes no order itself (every order write is a store function in
 * `orders.ts`, ruling R2) and only audit rows through `appendAudit`. Server only. Logs carry ids
 * and error names, never an amount.
 */
import { ObjectId } from "mongodb";
import { z } from "zod";
import { appendAudit, AUDIT_COLLECTION, type AuditEntry } from "../audit.ts";
import { getDb } from "../db/client.ts";
import { getDeps } from "../deps.ts";
import { getOrderNumbers } from "../orders/orders.ts";
import { GatewayError } from "../providers/types.ts";
import { log } from "../log.ts";
import type { StaffContext } from "./guard.ts";

const objectIdHex = z.string().regex(/^[0-9a-f]{24}$/);

// --- Payment mismatches ------------------------------------------------------------------------

export type MismatchReason = "order" | "amount" | "refunded" | "state";
const REASONS: readonly string[] = [
  "order",
  "amount",
  "refunded",
  "state",
] satisfies MismatchReason[];

/** One captured payment `capturePayment` could not apply, still waiting for staff. */
export type MismatchRow = {
  orderNumber: string;
  orderId: string;
  paymentId: string;
  reason: MismatchReason;
  source: string;
  amountPaise: number;
  expectedPaise: number;
  at: Date;
};

const MISMATCH = "payment.mismatch" satisfies AuditEntry["action"];
const RESOLVED = "payment.mismatch_resolved" satisfies AuditEntry["action"];
/** The most rows one list returns; the dashboard count is not capped. */
const MISMATCH_LIST_MAX = 500;

/**
 * Open mismatches, oldest first: the `payment.mismatch` rows (one per order and payment, by their
 * dedupe key) less those with a `payment.mismatch_resolved` row of the same order (`target.id`)
 * and `meta.paymentId`. One aggregate on the `action_at` index.
 */
function openMismatches(extra: Record<string, unknown>[]) {
  return [
    { $match: { action: { $in: [MISMATCH, RESOLVED] } } },
    {
      $group: {
        _id: { orderId: "$target.id", paymentId: "$meta.paymentId" },
        resolved: { $max: { $cond: [{ $eq: ["$action", RESOLVED] }, 1, 0] } },
        mismatch: {
          $push: { $cond: [{ $eq: ["$action", MISMATCH] }, { at: "$at", meta: "$meta" }, null] },
        },
      },
    },
    { $match: { resolved: 0 } },
    ...extra,
  ];
}

type Grouped = {
  _id: { orderId: string; paymentId: string };
  mismatch: ({ at: Date; meta: Record<string, string | number> } | null)[];
};

export async function listOpenMismatches(): Promise<MismatchRow[]> {
  const grouped = await (
    await getDb()
  )
    .collection(AUDIT_COLLECTION)
    .aggregate<Grouped>(openMismatches([]))
    .toArray();
  const found = grouped.flatMap((g) => {
    const m = g.mismatch.find((x) => x !== null);
    const { orderId, paymentId } = g._id;
    if (!m || !ObjectId.isValid(orderId) || typeof paymentId !== "string") return [];
    const { reason, source, amountPaise, expectedPaise } = m.meta;
    if (typeof reason !== "string" || !REASONS.includes(reason)) return [];
    if (typeof amountPaise !== "number" || typeof expectedPaise !== "number") return [];
    return [
      {
        orderId,
        paymentId,
        reason: reason as MismatchReason,
        source: String(source),
        amountPaise,
        expectedPaise,
        at: m.at,
      },
    ];
  });
  found.sort((a, b) => a.at.getTime() - b.at.getTime() || a.paymentId.localeCompare(b.paymentId));
  const rows = found.slice(0, MISMATCH_LIST_MAX);
  const numbers = await getOrderNumbers(rows.map((r) => new ObjectId(r.orderId)));
  return rows.map((r) => ({ orderNumber: numbers.get(r.orderId) ?? r.orderId, ...r }));
}

/** How many mismatches are open (the dashboard's `queues.mismatches`). */
export async function countOpenMismatches(): Promise<number> {
  const [row] = await (
    await getDb()
  )
    .collection(AUDIT_COLLECTION)
    .aggregate<{ n: number }>(openMismatches([{ $count: "n" }]))
    .toArray();
  return row?.n ?? 0;
}

export const ResolveMismatchBody = z.strictObject({
  orderId: objectIdHex,
  paymentId: z.string().regex(/^pay_[A-Za-z0-9_-]{1,60}$/),
  resolution: z.enum(["refunded_in_dashboard", "no_refund_needed"]),
  why: z.enum(["duplicate_report", "test_payment", "other"]).optional(),
});
export type ResolveMismatchBody = z.infer<typeof ResolveMismatchBody>;

export type ResolveMismatchError =
  | "not_found"
  | "not_refunded_at_gateway"
  | "gateway_unavailable"
  | "already_resolved"
  | "forbidden"
  | "why_required";

/**
 * Closes one open mismatch, after staff dealt with the duplicate or odd payment outside the app:
 *
 * 1. `no_refund_needed` is an admin's (`forbidden` otherwise, a role check recorded as an
 *    exception to "routes check capabilities", ruling R17) and needs `why` (`why_required`);
 * 2. the open `payment.mismatch` row of this order and payment must exist (`not_found`); one
 *    already resolved is `already_resolved`;
 * 3. `refunded_in_dashboard` asks the gateway afresh (`fetchPayment`): the payment must show
 *    its whole amount refunded, else `not_refunded_at_gateway`; any gateway error is
 *    `gateway_unavailable` and nothing is written;
 * 4. one `payment.mismatch_resolved` row (actor, resolution, `why`), keyed
 *    `payment.mismatch_resolved:<orderId>:<paymentId>` so a repeat or a race is
 *    `already_resolved`. The row is the only write, so it is made outside a transaction, as a
 *    dedupe key needs.
 *
 * Nothing here moves money: staff refund in the gateway's dashboard first.
 */
export async function resolveMismatch(i: {
  body: ResolveMismatchBody;
  staff: StaffContext;
  now: Date;
}): Promise<{ ok: true } | { ok: false; error: ResolveMismatchError }> {
  const { body, staff, now } = i;
  const { orderId, paymentId, resolution, why } = body;
  if (resolution === "no_refund_needed") {
    if (staff.role !== "admin") return { ok: false, error: "forbidden" };
    if (why === undefined) return { ok: false, error: "why_required" };
  }
  const col = (await getDb()).collection<AuditEntry>(AUDIT_COLLECTION);
  const keyOf = (action: string) => `${action}:${orderId}:${paymentId}`;
  if (!(await col.findOne({ dedupeKey: keyOf(MISMATCH) }, { projection: { _id: 1 } }))) {
    return { ok: false, error: "not_found" };
  }
  const resolvedKey = keyOf(RESOLVED);
  if (await col.findOne({ dedupeKey: resolvedKey }, { projection: { _id: 1 } })) {
    return { ok: false, error: "already_resolved" };
  }
  if (resolution === "refunded_in_dashboard") {
    try {
      const payment = await getDeps().payments.fetchPayment(paymentId);
      if (payment.amountRefundedPaise < payment.amountPaise) {
        return { ok: false, error: "not_refunded_at_gateway" };
      }
    } catch (e) {
      if (!(e instanceof GatewayError)) throw e;
      log.error("mismatch resolve", e, { orderId, paymentId });
      return { ok: false, error: "gateway_unavailable" };
    }
  }
  const written = await appendAudit({
    at: now,
    action: RESOLVED,
    actor: staff.actor,
    target: { type: "order", id: orderId },
    meta: { paymentId, resolution, ...(why === undefined ? {} : { why }) },
    dedupeKey: resolvedKey,
  });
  return written ? { ok: true } : { ok: false, error: "already_resolved" };
}
