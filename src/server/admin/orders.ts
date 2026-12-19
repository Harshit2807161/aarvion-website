/**
 * Staff order actions (Phase D, Task D6). Every status change goes through `applyTransition`
 * (its transaction writes the status, the `order.status` audit row and the customer message), and
 * money leaves only through `executeRefund`. This file writes nothing itself: the one other write,
 * the COD cash record, is the store function `recordCodCollected` (ruling R2: `orders.ts` is the
 * only writer of `orders`). Server only. Logs ids and error names only, never an AWB, link, note
 * or address.
 */
import { ObjectId, type ClientSession } from "mongodb";
import { z } from "zod";
import { plainText } from "../account/addresses.ts";
import { appendAudit } from "../audit.ts";
import { withTransaction } from "../db/transaction.ts";
import { countDeadNotifications } from "../notifications/outbox.ts";
import type { AddressSnapshot } from "../account/addresses.ts";
import type { CartTotals } from "../catalogue/cart-totals.ts";
import {
  applyTransition,
  countOrdersCreatedBetween,
  countOrdersInStatus,
  countPendingRx,
  countReturnsCashDue,
  countStaffQueue,
  findOrderByNumber,
  getRxSnapshots,
  listOrdersForStaffPage,
  listOtherLiveOrdersForUser,
  recordCodCollected,
  STAFF_QUEUES,
  type OrderDoc,
  type OrderRefund,
  type OrderStoreEvent,
  type RefundBlock,
} from "../orders/orders.ts";
import { isRxValidOn, type RxSnapshot } from "../prescriptions/validity.ts";
import type { RxListItem } from "../prescriptions/review.ts";
import type { OrderLine } from "../orders/rules.ts";
import {
  LATE_CANCEL_REASON,
  ORDER_STATUSES,
  type OrderStatus,
  type PaymentMethod,
  type PaymentStatus,
  type StatusHistoryEntry,
} from "../orders/status.ts";
import { itemsLabel } from "../orders/view.ts";
import { executeRefund, type RefundOutcome } from "../orders/refunds.ts";
import { ON_HOLD_TTL_MS } from "../orders/rules.ts";
import type { TransitionErrorCode } from "../orders/status.ts";
import { HttpError } from "../http.ts";
import { log } from "../log.ts";
import type { StaffContext } from "./guard.ts";
import { countOpenMismatches } from "./queues.ts";
import { returnBrief } from "./returns.ts";
import {
  istDayRange,
  ShipInput,
  STAFF_CANCEL_REASONS,
  STAFF_HOLD_REASONS,
  staffActions,
  type StaffAction,
} from "./rules.ts";

const expectedRev = z.int().min(0);

/** The action route's body: the order as the screen last saw it (`expectedRev`) and the action. */
export const StaffOrderAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("confirm"), expectedRev }),
  z.strictObject({ action: z.literal("hold"), reason: z.enum(STAFF_HOLD_REASONS), expectedRev }),
  z.strictObject({ action: z.literal("pack"), expectedRev }),
  z.strictObject({ action: z.literal("ship"), ...ShipInput.shape, expectedRev }),
  z.strictObject({ action: z.literal("deliver"), cashCollected: z.boolean(), expectedRev }),
  z.strictObject({
    action: z.literal("cancel"),
    reason: z.enum(STAFF_CANCEL_REASONS),
    note: plainText(1, 500).optional(),
    expectedRev,
  }),
  /** A shipped order the courier brought back: cancelled `rto` (D24 I2). */
  z.strictObject({ action: z.literal("return_to_sender"), expectedRev }),
  z.strictObject({ action: z.literal("cod_collected"), expectedRev }),
]);
export type StaffOrderAction = z.infer<typeof StaffOrderAction>;

export type ActOnOrderError =
  | TransitionErrorCode
  | "conflict"
  | "stale"
  | "not_found"
  | "not_cod"
  | "already_collected"
  | "rx_not_required"
  | "use_cancel_unpaid";

export type ActOnOrderResult =
  | { ok: true; order: OrderDoc; refund: RefundOutcome | null }
  | { ok: false; error: ActOnOrderError; order?: OrderDoc };

/**
 * An unpaid order whose payment checks the cron stopped (`checkBlocked`): it is cancelled only
 * with the queue's "Cancel unpaid" (`resolvePaymentCheck`), which asks the gateway for a captured
 * payment first. The plain cancel asks nothing, and the late-payment sweep may not see a payment
 * the gateway kept failing to report.
 */
const cancelNeedsGatewayCheck = (order: OrderDoc) =>
  order.status === "pending_payment" && order.payment.checkBlocked === true;

/**
 * The actions to offer staff on `order`: `staffActions`, less `hold` unless the order needs an Rx
 * (ruling R8: a hold's message and auto-cancel are about the prescription), and less `cancel` on
 * an unpaid order whose checks are blocked (`cancelNeedsGatewayCheck`).
 */
export function offeredActions(order: OrderDoc): StaffAction[] {
  return staffActions({
    status: order.status,
    method: order.payment.method,
    codCollectedAt: order.payment.codCollectedAt,
  }).filter(
    (a) =>
      (a !== "hold" || order.rxRequired) && (a !== "cancel" || !cancelNeedsGatewayCheck(order)),
  );
}

/**
 * When reconcile auto-cancels (with refund) an `on_hold` order that is not resolved: 7 days after
 * the hold, whatever its reason (ruling R8). Null for an order not on hold.
 */
export function holdAutoCancelAt(order: OrderDoc): Date | null {
  if (order.status !== "on_hold") return null;
  const held = order.statusHistory.at(-1);
  return held ? new Date(held.at.getTime() + ON_HOLD_TTL_MS) : null;
}

/** The order store event of a status action; `cod_collected` is not one. */
function eventFor(
  order: OrderDoc,
  body: Exclude<StaffOrderAction, { action: "cod_collected" }>,
  now: Date,
): OrderStoreEvent | "not_cod" {
  switch (body.action) {
    case "confirm":
      return { type: "confirm" };
    case "hold":
      return { type: "hold", reason: body.reason };
    case "pack":
      return { type: "pack" };
    case "ship":
      return {
        type: "ship",
        courier: body.courier,
        awb: body.awb,
        ...(body.trackingUrl === undefined ? {} : { trackingUrl: body.trackingUrl }),
      };
    case "deliver":
      if (!body.cashCollected) return { type: "deliver" };
      return order.payment.method === "cod" ? { type: "deliver", codCollectedAt: now } : "not_cod";
    case "cancel":
      return {
        type: "cancel",
        reason: body.reason,
        ...(body.note === undefined ? {} : { note: body.note }),
      };
    case "return_to_sender":
      return { type: "cancel", reason: LATE_CANCEL_REASON.shipped };
  }
}

/**
 * A staff member acts on order `number`, as the screen last saw it (`body.expectedRev`):
 *
 * 1. the order is read with no owner filter (`not_found`);
 * 2. a different `rev` is `stale`, with the fresh order, before anything is judged or written;
 *    `cod_collected` on an order already collected is `already_collected` first, whatever the rev;
 * 3. the action becomes an order store event (`deliver` with cash on a COD order stamps
 *    `codCollectedAt`; on a prepaid order it is `not_cod`; `hold` on an order with no Rx is
 *    `rx_not_required`; `cancel` on an unpaid order whose checks are blocked is `use_cancel_unpaid`;
 *    `return_to_sender` is a cancel with reason `rto`, which only a shipped order takes, as a
 *    packed one takes only `out_of_stock`) and goes through `applyTransition` as `by: "staff"`, which writes the
 *    status, the history, the audit row and the customer message in one transaction. A lost race
 *    (`conflict`) is re-read: `stale` with the fresh order if the order moved;
 * 4. `cod_collected` is `recordCodCollected`;
 * 5. after the commit, a `refund` effect runs `executeRefund` and its outcome is `refund`. A throw
 *    is logged by error name and answered `refund: "failed"`: the order is `refund_pending` and
 *    the cron finishes it.
 */
export async function actOnOrder(i: {
  number: string;
  body: StaffOrderAction;
  staff: StaffContext;
  now: Date;
}): Promise<ActOnOrderResult> {
  const { body, staff, now } = i;
  const order = await findOrderByNumber(i.number);
  if (!order) return { ok: false, error: "not_found" };

  if (body.action === "cod_collected") {
    if (order.payment.method !== "cod") return { ok: false, error: "not_cod", order };
    if (order.payment.codCollectedAt !== null) {
      return { ok: false, error: "already_collected", order };
    }
  }
  if (order.rev !== body.expectedRev) return { ok: false, error: "stale", order };

  if (body.action === "cod_collected") {
    if (order.status !== "delivered") return { ok: false, error: "invalid_transition", order };
    const done = await recordCodCollected({
      orderId: order._id,
      rev: order.rev,
      now,
      actor: staff.actor,
    });
    if (done) return { ok: true, order: done, refund: null };
    return lost(order, "already_collected");
  }

  if (body.action === "hold" && !order.rxRequired) {
    return { ok: false, error: "rx_not_required", order };
  }
  if (body.action === "cancel" && cancelNeedsGatewayCheck(order)) {
    return { ok: false, error: "use_cancel_unpaid", order };
  }
  const event = eventFor(order, body, now);
  if (event === "not_cod") return { ok: false, error: "not_cod", order };

  // Cash taken at delivery leaves the same trail as `cod_collected`: its audit row commits with
  // the delivery.
  const withCash = event.type === "deliver" && event.codCollectedAt !== undefined;
  const run = (session?: ClientSession) =>
    applyTransition({
      order,
      event,
      by: "staff",
      actor: staff.actor,
      now,
      ...(session ? { session } : {}),
    });
  const res = withCash
    ? await withTransaction(async (session) => {
        const r = await run(session);
        if (r.ok) {
          await appendAudit(
            {
              at: now,
              action: "order.cod_collected",
              actor: staff.actor,
              target: { type: "order", id: order._id.toHexString() },
            },
            { session },
          );
        }
        return r;
      })
    : await run();
  if (!res.ok) {
    if (res.error === "conflict") return lost(order, "conflict");
    return { ok: false, error: res.error, order };
  }
  const refund = res.effects.includes("refund") ? await refundAfterCommit(res.order, now) : null;
  return { ok: true, order: res.order, refund };
}

/** A conditional write missed: the fresh order says whether it moved (`stale`) or what to answer. */
async function lost(
  read: OrderDoc,
  fallback: "conflict" | "already_collected",
): Promise<ActOnOrderResult> {
  const fresh = await findOrderByNumber(read.number);
  if (!fresh) return { ok: false, error: "not_found" };
  if (fallback === "already_collected" && fresh.payment.codCollectedAt !== null) {
    return { ok: false, error: "already_collected", order: fresh };
  }
  return { ok: false, error: fresh.rev === read.rev ? fallback : "stale", order: fresh };
}

async function refundAfterCommit(order: OrderDoc, now: Date): Promise<RefundOutcome> {
  try {
    return await executeRefund(order._id, now);
  } catch (e) {
    log.error("staff cancel refund threw", e, { orderId: order._id.toHexString() });
    return "failed";
  }
}

// --- Staff reads (Task D7) ---------------------------------------------------------------------

/** The orders list query (`GET /api/admin/orders`): every key optional; they combine with AND. */
export const StaffOrderFilter = z.strictObject({
  status: z.enum(ORDER_STATUSES).optional(),
  queue: z.enum(STAFF_QUEUES).optional(),
  number: z
    .string()
    .regex(/^AAR-\d{4}-\d{5,}$/)
    .optional(),
  /** How the order is paid: `prepaid` is the staff screen's "Online". */
  method: z.enum(["cod", "prepaid"]).optional(),
  after: z.string().optional(),
});
export type StaffOrderFilter = z.infer<typeof StaffOrderFilter>;

export const STAFF_PAGE_SIZE = 50;

/** A page cursor: `<updatedAtMs>.<idHex>`, the sort key of the last row. Opaque to the client. */
const CURSOR_RE = /^(\d{1,15})\.([0-9a-f]{24})$/;
export const staffCursor = (o: Pick<OrderDoc, "updatedAt" | "_id">): string =>
  `${o.updatedAt.getTime()}.${o._id.toHexString()}`;

/** The sort key in a cursor, or null for anything that is not one. */
export function parseStaffCursor(raw: string): { updatedAt: Date; id: ObjectId } | null {
  const m = CURSOR_RE.exec(raw);
  return m ? { updatedAt: new Date(Number(m[1])), id: new ObjectId(m[2]!) } : null;
}

/** The Rx status staff see, from the stored status only (an approved Rx past its end is expired). */
function rxStatusOf(snap: RxSnapshot, now: Date): RxListItem["status"] {
  if (snap.status === "pending") return "under_review";
  if (snap.status === "rejected") return "rejected";
  return isRxValidOn(snap, now) ? "approved" : "expired";
}

export type StaffOrderRow = {
  number: string;
  status: OrderStatus;
  placedAt: string;
  customerName: string;
  itemsLabel: string;
  packs: number;
  payablePaise: number;
  method: PaymentMethod;
  paymentStatus: PaymentStatus;
  rxStatus: RxListItem["status"] | null;
  flags: {
    checkBlocked: boolean;
    refundBlocked: RefundBlock | null;
    codToCollect: boolean;
    /** A delivered COD order whose cash is recorded: its `payment.status` stays "pending" by design. */
    codCollected: boolean;
    returnOpen: boolean;
  };
  updatedAt: string;
  rev: number;
};

function toRow(o: OrderDoc, rxStatus: RxListItem["status"] | null): StaffOrderRow {
  return {
    number: o.number,
    status: o.status,
    placedAt: o.createdAt.toISOString(),
    customerName: o.address.name,
    itemsLabel: itemsLabel(o.lines),
    packs: o.totals.packs,
    payablePaise: o.totals.payablePaise,
    method: o.payment.method,
    paymentStatus: o.payment.status,
    rxStatus,
    flags: {
      checkBlocked: o.status === "pending_payment" && o.payment.checkBlocked === true,
      refundBlocked: o.payment.refund?.blocked ?? null,
      codToCollect:
        o.status === "delivered" && o.payment.method === "cod" && o.payment.codCollectedAt === null,
      codCollected: o.payment.method === "cod" && o.payment.codCollectedAt !== null,
      returnOpen: o.status === "delivered" && o.return?.status === "open",
    },
    updatedAt: o.updatedAt.toISOString(),
    rev: o.rev,
  };
}

/** A page of orders, oldest change first, 50 a page; `next` is the cursor of the following page (`after`); a malformed one is 400 `invalid_cursor`. */
export async function listOrdersForStaff(
  filter: StaffOrderFilter,
  now: Date,
): Promise<{ rows: StaffOrderRow[]; next: string | null }> {
  const after = filter.after === undefined ? null : parseStaffCursor(filter.after);
  if (filter.after !== undefined && !after) throw new HttpError(400, "invalid_cursor");
  const docs = await listOrdersForStaffPage({
    now,
    ...(filter.status ? { status: filter.status } : {}),
    ...(filter.queue ? { queue: filter.queue } : {}),
    ...(filter.number ? { number: filter.number } : {}),
    ...(filter.method ? { method: filter.method } : {}),
    ...(after ? { after } : {}),
    limit: STAFF_PAGE_SIZE,
  });
  const page = docs.slice(0, STAFF_PAGE_SIZE);
  const snaps = await getRxSnapshots(page.flatMap((o) => (o.rxId ? [o.rxId] : [])));
  const rows = page.map((o) => {
    const snap = o.rxId ? snaps.get(o.rxId.toHexString()) : undefined;
    return toRow(o, snap ? rxStatusOf(snap, now) : null);
  });
  const last = page.at(-1);
  return { rows, next: docs.length > STAFF_PAGE_SIZE && last ? staffCursor(last) : null };
}

/** One of the customer's other live orders (ruling R15). */
export type StaffOtherOrder = {
  number: string;
  status: OrderStatus;
  method: PaymentMethod;
  paymentStatus: PaymentStatus;
  placedAt: string;
  /** Two orders of one cart revision: a double tap that slipped through, probably. */
  possibleDuplicate: boolean;
};

/** What the order pages show of a return (`returnBrief`): never the note or a staff id. */
export type StaffOrderReturn = NonNullable<ReturnType<typeof returnBrief>>;

export type StaffOrderView = StaffOrderRow & {
  lines: OrderLine[];
  totals: CartTotals;
  address: AddressSnapshot;
  payment: {
    method: PaymentMethod;
    status: PaymentStatus;
    paidAt: string | null;
    codCollectedAt: string | null;
    refund: OrderRefund | null;
    checkBlocked: boolean;
  };
  shipment: NonNullable<OrderDoc["shipment"]> | null;
  cancel: OrderDoc["cancel"];
  return: StaffOrderReturn | null;
  history: (Omit<StatusHistoryEntry, "at"> & { at: string })[];
  /** The Rx as ops may see it: its id and status, never the patient or the file (ruling R16). */
  rx: { id: string; status: RxListItem["status"] } | null;
  actions: StaffAction[];
  /** When reconcile auto-cancels an order on hold (ISO), else null (ruling R8). */
  holdAutoCancelAt: string | null;
  otherOrders: StaffOtherOrder[];
};

/** The staff view of `order` at `now` (reads the Rx status and the customer's other orders). */
export async function buildStaffOrderView(order: OrderDoc, now: Date): Promise<StaffOrderView> {
  const [snaps, others] = await Promise.all([
    getRxSnapshots(order.rxId ? [order.rxId] : []),
    listOtherLiveOrdersForUser(order.userId, order._id),
  ]);
  const snap = order.rxId ? snaps.get(order.rxId.toHexString()) : undefined;
  const rxStatus = snap ? rxStatusOf(snap, now) : null;
  const cancelAt = holdAutoCancelAt(order);
  return {
    ...toRow(order, rxStatus),
    lines: order.lines,
    totals: order.totals,
    address: order.address,
    payment: {
      method: order.payment.method,
      status: order.payment.status,
      paidAt: order.payment.paidAt?.toISOString() ?? null,
      codCollectedAt: order.payment.codCollectedAt?.toISOString() ?? null,
      refund: order.payment.refund,
      checkBlocked: order.payment.checkBlocked === true,
    },
    shipment: order.shipment,
    cancel: order.cancel,
    return: returnBrief(order),
    history: order.statusHistory.map((h) => ({ ...h, at: h.at.toISOString() })),
    rx: order.rxId && rxStatus ? { id: order.rxId.toHexString(), status: rxStatus } : null,
    actions: offeredActions(order),
    holdAutoCancelAt: cancelAt?.toISOString() ?? null,
    otherOrders: others.map((o) => ({
      number: o.number,
      status: o.status,
      method: o.payment.method,
      paymentStatus: o.payment.status,
      placedAt: o.createdAt.toISOString(),
      possibleDuplicate: o.cartRev === order.cartRev,
    })),
  };
}

/**
 * What an action answer carries about the order: enough to resolve a conflict (the fresh `rev` and
 * the actions on offer) and nothing personal. The full view is only served by the audited detail
 * read (`getOrderForStaff`), so the client re-fetches it.
 */
export type StaffOrderBrief = {
  number: string;
  status: OrderStatus;
  rev: number;
  actions: StaffAction[];
};

export function staffOrderBrief(order: OrderDoc): StaffOrderBrief {
  return {
    number: order.number,
    status: order.status,
    rev: order.rev,
    actions: offeredActions(order),
  };
}

/**
 * The detail of order `number` for `staff`, or null for an unknown number. The `order.view` audit
 * row (actor, order id; no contact detail) is written before anything is returned: if it fails,
 * this throws and nothing is shown (fail closed).
 */
export async function getOrderForStaff(
  number: string,
  staff: StaffContext,
  now: Date,
): Promise<StaffOrderView | null> {
  const order = await findOrderByNumber(number);
  if (!order) return null;
  await appendAudit({
    at: now,
    action: "order.view",
    actor: staff.actor,
    target: { type: "order", id: order._id.toHexString() },
  });
  return buildStaffOrderView(order, now);
}

export type DashboardCounts = {
  rxPending: number;
  toPack: number;
  toShip: number;
  /** Placed orders only a staff confirm can move: no Rx, or an approved one (queue `needs_confirm`). */
  needsConfirm: number;
  today: { total: number; cod: number; prepaid: number };
  queues: {
    /** Open payment mismatches (D8, `countOpenMismatches`). */
    mismatches: number;
    checkBlocked: number;
    refundsBlocked: number;
    codToCollect: number;
    returnsOpen: number;
    /** Approved COD returns whose cash-back is not yet recorded (D9, `settleReturn`). */
    returnsCashDue: number;
    /** Orders placed, confirmed or packed on an approved Rx that has lapsed (queue `rx_lapsed`). */
    rxLapsed: number;
    /** Dead notifications (D13, `countDeadNotifications`). */
    deadNotifications: number;
  };
};

/** The counts on the staff dashboard; "today" is the IST calendar day containing `now`. */
export async function dashboardCounts(now: Date): Promise<DashboardCounts> {
  const { start, end } = istDayRange(now);
  const [
    rxPending,
    toPack,
    toShip,
    needsConfirm,
    today,
    checkBlocked,
    refundsBlocked,
    codToCollect,
    returnsOpen,
    returnsCashDue,
    rxLapsed,
    deadNotifications,
    mismatches,
  ] = await Promise.all([
    countPendingRx(),
    countOrdersInStatus("confirmed"),
    countOrdersInStatus("packed"),
    countStaffQueue("needs_confirm", now),
    countOrdersCreatedBetween(start, end),
    countStaffQueue("check_blocked", now),
    countStaffQueue("refund_blocked", now),
    countStaffQueue("cod_to_collect", now),
    countStaffQueue("return_open", now),
    countReturnsCashDue(),
    countStaffQueue("rx_lapsed", now),
    countDeadNotifications(),
    countOpenMismatches(),
  ]);
  return {
    rxPending,
    toPack,
    toShip,
    needsConfirm,
    today,
    queues: {
      mismatches,
      checkBlocked,
      refundsBlocked,
      codToCollect,
      returnsOpen,
      returnsCashDue,
      rxLapsed,
      deadNotifications,
    },
  };
}
