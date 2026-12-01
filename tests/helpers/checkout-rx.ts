import type { CheckoutPastRx, CheckoutRxOption } from "../../src/server/orders/checkout";
import { rxListItem } from "./rx-list-item";

/** A checkout prescription option (an `RxListItem` plus `usable`): usable and under review unless overridden. */
export const opt = (extra: Partial<CheckoutRxOption>): CheckoutRxOption => ({
  ...rxListItem(),
  usable: true,
  ...extra,
});
export const APPROVED = opt({
  id: "000000000000000000000001",
  patientName: "Priya Sharma",
  uploadedAt: "2026-11-12T08:00:00.000Z",
  status: "approved",
  validUntilDay: "2027-05-10",
});
export const PENDING = opt({
  id: "000000000000000000000002",
  patientName: "Rakesh Sharma",
  kind: "pdf",
  pages: 2,
  uploadedAt: "2026-11-29T08:00:00.000Z",
});
export const EXPIRED = opt({
  id: "000000000000000000000003",
  patientName: "Priya Sharma",
  uploadedAt: "2026-03-02T08:00:00.000Z",
  status: "expired",
  expiredOnDay: "2026-08-28",
  usable: false,
});
export const REJECTED = opt({
  id: "000000000000000000000004",
  patientName: "Priya Sharma",
  status: "rejected",
  rejection: { reason: "unreadable", note: null },
  usable: false,
});
export const PAST: CheckoutPastRx[] = [
  {
    orderNumber: "AAR-2610-00017",
    orderedAt: "2026-10-22T08:00:00.000Z",
    itemsLabel: "Bemptor-180, Vildage-M 50/500",
    rx: opt({
      id: "000000000000000000000005",
      patientName: "Rakesh Sharma",
      status: "approved",
      validUntilDay: "2027-04-20",
    }),
  },
  {
    orderNumber: "AAR-2604-00003",
    orderedAt: "2026-04-14T08:00:00.000Z",
    itemsLabel: "Sacuwin 50",
    rx: opt({
      id: "000000000000000000000006",
      status: "expired",
      expiredOnDay: "2026-10-10",
      usable: false,
    }),
  },
];
