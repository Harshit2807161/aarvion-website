import { cartTotals } from "../../src/server/catalogue/cart-totals";
import type { OrderLine } from "../../src/server/orders/rules";
import type { OrderDoc } from "../../src/server/orders/orders";
import type { OrderStatus, StatusHistoryEntry } from "../../src/server/orders/status";
import { orderTimeline, type OrderView, type TimelineStep } from "../../src/server/orders/view";

export const ORDER_NUMBER = "AAR-2612-00042";
const PLACED = "2026-12-10T05:12:00.000Z"; // 10:42 am IST
const LATER = "2026-12-10T06:45:00.000Z"; // 12:15 pm IST

export const orderLine = (over: Partial<OrderLine> = {}): OrderLine => ({
  slug: "sacuwin-100",
  name: "Sacuwin 100",
  packLabel: "30 tablets",
  rxRequired: true,
  mrpPaise: 40700,
  unitPaise: 38700,
  qty: 2,
  image: { src: "/products/sacuwin-100/cutout-abcdef12.webp", width: 400, height: 400, alt: "" },
  ...over,
});

/** The statuses an order passes through on its way to `status` (a held or cancelled one left from `placed`). */
const PATH: Partial<Record<OrderStatus, OrderStatus[]>> = {
  on_hold: ["on_hold"],
  confirmed: ["confirmed"],
  packed: ["confirmed", "packed"],
  shipped: ["confirmed", "packed", "shipped"],
  delivered: ["confirmed", "packed", "shipped", "delivered"],
  cancelled: ["cancelled"],
};

/**
 * The timeline the server gives an order in `status`: the real `orderTimeline`, not a copy of it,
 * so a UI test sees exactly what the page gets (the `current` step is the one in progress: a
 * packed order has `shipped` current, a shipped one `delivered`). An Rx order unless `rxRequired`
 * is false.
 */
export function timelineOf(status: OrderStatus, { rxRequired = true } = {}): TimelineStep[] {
  let from: OrderStatus = "placed";
  const statusHistory: StatusHistoryEntry[] = (PATH[status] ?? []).map((to) => {
    const e = { from, to, at: new Date(LATER), by: "staff" } as const;
    from = to;
    return e;
  });
  const order = {
    status,
    rxRequired,
    createdAt: new Date(PLACED),
    updatedAt: new Date(LATER),
    statusHistory,
    shipment:
      status === "shipped" || status === "delivered"
        ? { courier: "Example Courier", awb: "AWB1", trackingUrl: "https://track.example.com/EXC1" }
        : null,
  } as OrderDoc;
  return orderTimeline(order, null);
}

/** An Rx, cash-on-delivery order in `status`, as `GET /api/orders/[number]` returns it. */
export function orderViewOf(
  status: OrderStatus = "placed",
  over: Partial<OrderView> = {},
): OrderView {
  const lines = [orderLine()];
  return {
    number: ORDER_NUMBER,
    status,
    placedAt: PLACED,
    lines,
    totals: cartTotals(lines),
    payment: { method: "cod", status: "pending", codCollected: false },
    address: {
      name: "Priya Sharma",
      mobile: "9876543210",
      line1: "12 Park Street",
      line2: "Patparganj",
      pincode: "110092",
      city: "New Delhi",
      state: "Delhi",
    },
    rx: {
      id: "0123456789abcdef01234567",
      patientName: "Priya Sharma",
      kind: "image",
      pages: 1,
      uploadedAt: PLACED,
      status: status === "on_hold" ? "rejected" : "under_review",
      validUntilDay: null,
      expiredOnDay: null,
      rejection: status === "on_hold" ? { reason: "outdated", note: null } : null,
    },
    timeline: timelineOf(status),
    canCancel: ["pending_payment", "placed", "on_hold", "confirmed"].includes(status),
    canPay: false,
    holdEndsAt: status === "on_hold" ? "2026-12-17T06:45:00.000Z" : null, // LATER + 7 days
    notify: { sms: true, email: true },
    cancel: status === "cancelled" ? { reason: "ordered_by_mistake", by: "customer" } : null,
    ...over,
  };
}
