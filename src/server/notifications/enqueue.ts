import type { ClientSession } from "mongodb";
import type { ObjectId } from "mongodb";
import { findUserById } from "../auth/users.ts";
import { getSiteEnv } from "../env.ts";
import type { OrderDoc } from "../orders/orders.ts";
import { RX_REJECTED_CANCEL_REASON, type OrderStatus } from "../orders/status.ts";
import { isMockForbidden } from "../providers/guard.ts";
import { enqueueNotification } from "./outbox.ts";
import { smsOffered } from "./sms-config.ts";
import {
  NOTIFY_CHANNELS,
  notifyTypeFor,
  notifyVarsSchema,
  orderLink,
  verifiedDestination,
  type NotifyChannel,
  type NotifyType,
  type NotifyVars,
} from "./rules.ts";

/**
 * The order store's hooks into the outbox (N9). The order store calls these inside the order
 * change's own transaction, with its `session`, so a message exists if and only if the change
 * committed: a rolled-back change leaves none, and a driver retry or a replayed change writes
 * none twice (the outbox upserts on `dedupeKey`). Nothing here logs or reads a clock.
 */

/**
 * The message payload for `order`: the number, our order link, and for a shipped order its
 * courier, AWB and tracking link. Each shipment value is kept only if `NotifyVars` accepts it;
 * one it refuses (an `http` or userinfo tracking URL, a courier name with brackets, an AWB with a
 * slash) is dropped to null here, so a bad shipment value can never abort an order change. The
 * number and link are ours, and a failure there is a bug that does abort it.
 */
function orderVars(order: OrderDoc): NotifyVars {
  const { appUrl } = getSiteEnv();
  const base: NotifyVars = {
    number: order.number,
    link: orderLink(appUrl, order.number),
    courier: null,
    awb: null,
    trackingUrl: null,
  };
  const ship = order.shipment;
  if (!ship) return base;
  const schema = notifyVarsSchema(appUrl, { production: isMockForbidden() });
  const keep = (key: "courier" | "awb" | "trackingUrl", value: string | null) =>
    value !== null && schema.safeParse({ ...base, [key]: value }).success ? value : null;
  return {
    ...base,
    courier: keep("courier", ship.courier),
    awb: keep("awb", ship.awb),
    trackingUrl: keep("trackingUrl", ship.trackingUrl),
  };
}

/**
 * The channels a message to `userId` can go on: those where the account has a verified phone or
 * email now, read in the caller's transaction. A phone-only customer gets no email row (and an
 * email-only one no SMS row): the sender would only skip it, and the staff Messages card listed it
 * as a waiting message that never goes anywhere (V3 m12). An erased account has no channel, and
 * nobody has an SMS one while SMS is off: a phone-only customer's order then changes with no message.
 */
async function channelsFor(userId: ObjectId, session: ClientSession): Promise<NotifyChannel[]> {
  const user = await findUserById(userId, { session });
  if (!user) return [];
  const channels = smsOffered() ? NOTIFY_CHANNELS : (["email"] as const);
  return channels.filter((c) => verifiedDestination(user, c) !== null);
}

/**
 * Enqueues the message a status change makes, if any (`notifyTypeFor`), on each channel the customer has.
 * `order` is the order after the change and `from` its status before, null for a COD placement.
 * The key's `seq` is the history entry the change pushed, or `"placed"` for a COD placement
 * (inserted with an empty history; index 0 belongs to its first change). Returns the type, or null.
 */
export async function enqueueOrderNotifications(i: {
  order: OrderDoc;
  from: OrderStatus | null;
  now: Date;
  session: ClientSession;
}): Promise<NotifyType | null> {
  const { order } = i;
  const type = notifyTypeFor({
    from: i.from,
    to: order.status,
    rxRequired: order.rxRequired,
    rxRejected: order.cancel?.reason === RX_REJECTED_CANCEL_REASON,
  });
  if (type === null) return null;
  const seq = i.from === null ? "placed" : order.statusHistory.length - 1;
  await enqueueNotification({
    channels: await channelsFor(order.userId, i.session),
    key: { orderId: order._id, seq },
    type,
    userId: order.userId,
    vars: orderVars(order),
    now: i.now,
    session: i.session,
  });
  return type;
}

/** Enqueues `refunded` (seq `"refund"`) for an order whose payment just became `refunded`. */
export async function enqueueRefunded(i: {
  order: OrderDoc;
  now: Date;
  session: ClientSession;
}): Promise<void> {
  await enqueueNotification({
    channels: await channelsFor(i.order.userId, i.session),
    key: { orderId: i.order._id, seq: "refund" },
    type: "refunded",
    userId: i.order.userId,
    vars: orderVars(i.order),
    now: i.now,
    session: i.session,
  });
}
