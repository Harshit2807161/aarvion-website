import type { ObjectId } from "mongodb";
import { listAddresses, type AddressSnapshot, type AddressView } from "../account/addresses.ts";
import { findUserById } from "../auth/users.ts";
import { readCart } from "../cart/carts.ts";
import type { CartTotals } from "../catalogue/cart-totals.ts";
import { getDb } from "../db/client.ts";
import { HttpError } from "../http.ts";
import { log } from "../log.ts";
import { NOTIFICATIONS_COLLECTION, type NotificationDoc } from "../notifications/outbox.ts";
import { listOrdersForUser, type OrderDoc } from "../orders/orders.ts";
import { listRxForUser, type RxDoc } from "../prescriptions/prescriptions.ts";

// DPDP right of access: everything the store holds about one customer, as plain JSON. Pure
// reads of the caller's own rows. The shape is an allow-list built field by field, so a field
// added to a stored document never reaches a download by accident. Nothing here logs, writes or
// reads a clock: the caller passes `now`.

export const EXPORT_FORMAT = "aarvion-export-v1";

/**
 * The most orders, prescriptions or notifications one export reads of each kind. A customer's
 * history is far below it (orders are rate limited, notifications expire after 90 days); one
 * above it is refused (409 `export_too_large`) rather than hand over a file that silently stops.
 */
export const EXPORT_MAX_RECORDS = 5000;

export type PersonalExport = {
  format: typeof EXPORT_FORMAT;
  exportedAt: string;
  account: {
    id: string;
    phone: string | null;
    email: string | null;
    phoneVerifiedAt: string | null;
    emailVerifiedAt: string | null;
    name: string | null;
    createdAt: string;
    lastLoginAt: string;
    consents: {
      channel: string;
      termsVersion: string;
      termsAt: string;
      adultAt: string;
      marketing: { optedIn: boolean; at: string };
    } | null;
  };
  addresses: AddressView[];
  orders: {
    number: string;
    status: string;
    createdAt: string;
    lines: { name: string; packLabel: string; qty: number; unitPaise: number }[];
    totals: CartTotals;
    address: AddressSnapshot;
    payment: { method: string; status: string };
    history: { status: string; at: string }[];
    /** Null when the order has no return. Staff notes and ids are never exported. */
    return: { status: string; reason: string; requestedAt: string } | null;
  }[];
  prescriptions: {
    id: string;
    patientName: string;
    status: string;
    rxDate: string | null;
    validUntil: string | null;
    uploadedAt: string;
    kind: string;
    pages: number;
    rejection: { reason: string; note: string | null } | null;
  }[];
  cart: { slug: string; qty: number }[];
  notifications: { type: string; channel: string; status: string; createdAt: string }[];
};

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

function exportOrder(o: OrderDoc): PersonalExport["orders"][number] {
  return {
    number: o.number,
    status: o.status,
    createdAt: o.createdAt.toISOString(),
    lines: o.lines.map((l) => ({
      name: l.name,
      packLabel: l.packLabel,
      qty: l.qty,
      unitPaise: l.unitPaise,
    })),
    totals: o.totals,
    address: o.address,
    payment: { method: o.payment.method, status: o.payment.status },
    history: o.statusHistory.map((h) => ({ status: h.to, at: h.at.toISOString() })),
    return: o.return
      ? {
          status: o.return.status,
          reason: o.return.reason,
          requestedAt: o.return.reportedAt.toISOString(),
        }
      : null,
  };
}

/** The file's key, hash and the reviewer's identity stay out: a decision shows its reason and note. */
function exportRx(r: RxDoc): PersonalExport["prescriptions"][number] {
  return {
    id: r._id.toHexString(),
    patientName: r.patientName,
    status: r.status,
    rxDate: iso(r.rxDate),
    validUntil: iso(r.validUntil),
    uploadedAt: r.createdAt.toISOString(),
    kind: r.file.kind,
    pages: r.file.pages,
    rejection:
      r.review?.kind === "rejected" ? { reason: r.review.reason, note: r.review.note } : null,
  };
}

/** Over the cap is a 409, never a truncated file; the counts (no content) are logged. */
function assertWithinCap(counts: { orders: number; prescriptions: number; notifications: number }) {
  if (Object.values(counts).some((n) => n > EXPORT_MAX_RECORDS)) {
    log.warn("export too large", counts);
    throw new HttpError(409, "export_too_large");
  }
}

async function listNotifications(userId: ObjectId): Promise<NotificationDoc[]> {
  return (await getDb())
    .collection<NotificationDoc>(NOTIFICATIONS_COLLECTION)
    .find({ userId })
    .sort({ createdAt: -1 })
    .limit(EXPORT_MAX_RECORDS + 1)
    .toArray();
}

/** Everything held about `userId`, and nothing about anyone else. Throws if the user is gone. */
export async function buildExport(userId: ObjectId, now: Date): Promise<PersonalExport> {
  const user = await findUserById(userId);
  if (!user) throw new Error("export_user_missing");
  const [addresses, orders, prescriptions, cart, notifications] = await Promise.all([
    listAddresses(userId),
    listOrdersForUser(userId, EXPORT_MAX_RECORDS + 1),
    listRxForUser(userId, EXPORT_MAX_RECORDS + 1),
    readCart(userId),
    listNotifications(userId),
  ]);
  assertWithinCap({
    orders: orders.length,
    prescriptions: prescriptions.length,
    notifications: notifications.length,
  });
  const c = user.consents;
  return {
    format: EXPORT_FORMAT,
    exportedAt: now.toISOString(),
    account: {
      id: user._id.toHexString(),
      phone: user.phone ?? null,
      email: user.email ?? null,
      phoneVerifiedAt: iso(user.phoneVerifiedAt),
      emailVerifiedAt: iso(user.emailVerifiedAt),
      name: user.name ?? null,
      createdAt: user.createdAt.toISOString(),
      lastLoginAt: user.lastLoginAt.toISOString(),
      consents: c
        ? {
            channel: c.channel,
            termsVersion: c.termsPrivacy.version,
            termsAt: c.termsPrivacy.at.toISOString(),
            adultAt: c.adult.at.toISOString(),
            marketing: { optedIn: c.marketing.optedIn, at: c.marketing.at.toISOString() },
          }
        : null,
    },
    addresses,
    orders: orders.map(exportOrder),
    prescriptions: prescriptions.map(exportRx),
    cart: (cart?.lines ?? []).map((l) => ({ slug: l.slug, qty: l.qty })),
    notifications: notifications.map((n) => ({
      type: n.type,
      channel: n.channel,
      status: n.status,
      createdAt: n.createdAt.toISOString(),
    })),
  };
}
