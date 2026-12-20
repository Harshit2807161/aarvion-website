import { type ReactElement, isValidElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { AdminGate } from "@/components/admin/admin-gate";
import { NotificationsPanel } from "@/components/admin/notifications-panel";
import { OrderDetail } from "@/components/admin/order-detail";

/**
 * The staff pages with SMS on and off (`SMS_PROVIDER=none`): each hands `smsOffered()` to its client
 * component, which then asks staff for an email and promises the customer email only. The store
 * pages are in `src/app/sms-off-pages.test.tsx`.
 */
const sms = vi.hoisted(() => ({ on: true }));
vi.mock("@/server/notifications/sms-config", () => ({ smsOffered: () => sms.on }));
vi.mock("next/server", () => ({ connection: vi.fn(async () => {}) }));

import AdminOrderPage from "./admin/orders/[number]/page";
import AdminNotificationsPage from "./admin/notifications/page";
import AdminLayout from "./layout";

/** The props of the first `type` element in a page's tree. */
function propsOf(node: unknown, type: unknown): Record<string, unknown> | null {
  if (Array.isArray(node)) {
    for (const n of node) {
      const hit = propsOf(n, type);
      if (hit) return hit;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const el = node as ReactElement<Record<string, unknown>>;
  if (el.type === type) return el.props;
  return propsOf(Object.values(el.props), type);
}

describe("staff pages with SMS on and off", () => {
  it.each([true, false])(
    "pass smsOffered (%s) to the gate, the order page and the messages page",
    async (on) => {
      sms.on = on;
      const gate = await AdminLayout({ children: null });
      const order = await AdminOrderPage({ params: Promise.resolve({ number: "AAR-2612-00001" }) });
      expect(propsOf(gate, AdminGate)).toMatchObject({ smsOffered: on });
      expect(propsOf(order, OrderDetail)).toMatchObject({ smsOffered: on });
      expect(propsOf(AdminNotificationsPage(), NotificationsPanel)).toMatchObject({
        smsOffered: on,
      });
    },
  );
});
